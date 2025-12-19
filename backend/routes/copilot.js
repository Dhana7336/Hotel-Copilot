

const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');

// Import services
const dataLoader = require('../services/dataLoader');
const agent = require('../copilot/agent');
const llmService = require('../services/llmService');
const { validateString, sanitizeInput } = require('../middleware/validation');

// Import new clean modules
const { buildActionProposal } = require('../utils/actionProposal');
const { generatePricingRecommendation } = require('../pricing/competitorPricing');
const { processApprovalFlow, saveAuditEntry, createAuditEntry } = require('../utils/approvalFlow');
const { calculateOccupancy, calculateRevenue, estimateRevenueImpact } = require('../utils/revenueCalculations');

// Import sub-routers
const chatRoutes = require('./chatRoutes');
const actionRoutes = require('./actionRoutes');
const dataRoutes = require('./dataRoutes');
const agentRoutes = require('./agentRoutes');

const AUDIT_PATH = path.resolve(__dirname, '../data/audit.json');

// Mount sub-routers for additional endpoints
router.use('/chat-simple', chatRoutes);
router.use('/actions', actionRoutes);
router.use('/data', dataRoutes);
router.use('/agent-flow', agentRoutes);


router.post('/chat', async (req, res) => {
  try {
    const { prompt, conversationHistory, operator, sessionId } = req.body || {};

    if (!prompt) {
      return res.status(400).json({ error: 'Missing prompt' });
    }

    const promptValidation = validateString(prompt, 'prompt', 1, 10000);
    if (!promptValidation.valid) {
      return res.status(400).json({ error: promptValidation.error });
    }

    const sanitizedPrompt = sanitizeInput(prompt);

    // Get context data
    const contextData = {
      rooms: dataLoader.rooms || [],
      competitors: dataLoader.competitors || [],
      reservations: dataLoader.reservations || []
    };

    // Check for approval flow first
    const approvalCheck = processApprovalFlow(sanitizedPrompt, sessionId || 'default', conversationHistory);

    if (approvalCheck.type === 'APPROVAL' && approvalCheck.actionProposal) {
      return res.json({
        ok: true,
        text: approvalCheck.message,
        actionProposal: approvalCheck.actionProposal,
        source: 'approval-flow'
      });
    }

    if (approvalCheck.type === 'REJECTION') {
      return res.json({
        ok: true,
        text: approvalCheck.message,
        actionProposal: null,
        source: 'approval-flow'
      });
    }

    // Try new action proposal builder first
    let actionProposal = buildActionProposal(sanitizedPrompt, contextData);

    // Check if LLM is available for richer responses
    if (llmService.isAvailable()) {
      try {
        const systemPrompt = buildSystemPrompt(contextData);
        const messages = buildMessages(conversationHistory, sanitizedPrompt);
        const llmResponse = await llmService.chat(messages, { systemPrompt });

        return res.json({
          ok: true,
          text: llmResponse.content || llmResponse,
          actionProposal: actionProposal.actionName ? actionProposal : null,
          source: 'llm'
        });
      } catch (llmError) {
        console.error('LLM error, falling back to rule-based:', llmError.message);
      }
    }

    // Build response text
    let responseText = '';
    if (actionProposal.actionName) {
      responseText = `**${actionProposal.description}**\n\n`;
      responseText += `📊 ${actionProposal.reasoning}\n\n`;
      if (actionProposal.impact) {
        responseText += `📈 Impact: `;
        if (actionProposal.impact.currentPrice && actionProposal.impact.newPrice) {
          responseText += `$${actionProposal.impact.currentPrice} → $${actionProposal.impact.newPrice}`;
        }
        if (actionProposal.impact.priceChange) {
          responseText += ` (${actionProposal.impact.priceChange})`;
        }
        responseText += '\n\n';
      }
      if (actionProposal.confidence) {
        responseText += `Confidence: ${Math.round(actionProposal.confidence * 100)}%\n\n`;
      }
      responseText += 'Would you like me to apply this change? (yes/no)';
    } else {
      responseText = actionProposal.description || 'How can I help you with hotel pricing today?';
      if (actionProposal.suggestions) {
        responseText += '\n\nTry asking:\n' + actionProposal.suggestions.map(s => `• ${s}`).join('\n');
      }
    }

    res.json({
      ok: true,
      text: responseText,
      actionProposal: actionProposal.actionName ? actionProposal : null,
      source: 'rule-based'
    });

  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ error: 'Chat request failed', details: err.message });
  }
});

router.post('/suggest', async (req, res) => {
  try {
    const { roomType, intent } = req.body || {};

    const roomsData = dataLoader.rooms || [];
    const competitors = dataLoader.competitors || [];
    const reservations = dataLoader.reservations || [];

    // Enrich room data using utility functions
    const enrichedRooms = roomsData.map(room => {
      const type = room.room_type || room['Room Type'];
      const basePrice = room.base_price || room['Base Price'] || 150;
      const totalRooms = room.total_rooms || room['Total Rooms'] || 10;

      // Use revenueCalculations for occupancy
      const occupancyData = calculateOccupancy(reservations, type, totalRooms);

      // Use competitor pricing engine for recommendations
      const pricingRec = generatePricingRecommendation(type, basePrice, competitors, occupancyData.rate);

      return {
        id: type.toLowerCase().replace(/\s+/g, '-'),
        name: type,
        currentPrice: basePrice,
        occupancy: occupancyData.rate,
        competitorAvg: pricingRec.competitorAvg,
        totalRooms,
        bookedRooms: occupancyData.bookedRooms,
        recommendation: pricingRec
      };
    });

    // Filter by room type if specified
    let targetRooms = enrichedRooms;
    if (roomType) {
      targetRooms = enrichedRooms.filter(r =>
        r.name.toLowerCase().includes(roomType.toLowerCase())
      );
    }

    // Generate suggestions using competitor-based pricing
    const suggestions = targetRooms.map(room => {
      const rec = room.recommendation;
      const impact = estimateRevenueImpact(
        room.currentPrice,
        rec.suggestedPrice,
        room.occupancy,
        room.totalRooms,
        30
      );

      return {
        roomType: room.name,
        currentPrice: room.currentPrice,
        suggestedPrice: rec.suggestedPrice,
        change: rec.priceChange,
        occupancy: Math.round(room.occupancy * 100) + '%',
        competitorAvg: rec.competitorAvg,
        reasoning: rec.reasoning,
        impact: {
          projectedRevenue: impact.projectedRevenue,
          revenueDelta: impact.revenueDelta,
          riskLevel: impact.riskLevel
        }
      };
    });

    res.json({
      ok: true,
      suggestions,
      context: {
        totalRooms: targetRooms.reduce((sum, r) => sum + r.totalRooms, 0),
        avgOccupancy: Math.round(targetRooms.reduce((sum, r) => sum + r.occupancy, 0) / targetRooms.length * 100) + '%',
        intent: intent || 'review'
      }
    });

  } catch (err) {
    console.error('Suggest error:', err);
    res.status(500).json({ error: 'Failed to generate suggestions', details: err.message });
  }
});

/**
 * POST /api/copilot/apply
 * Apply an approved action
 */
router.post('/apply', async (req, res) => {
  try {
    const { actionName, parameters, operator, operatorName, prompt } = req.body;

    if (!actionName || !parameters) {
      return res.status(400).json({ error: 'Missing actionName or parameters' });
    }

    const actions = require('../copilot/actions');

    // Verify action exists
    if (typeof actions[actionName] !== 'function') {
      return res.status(400).json({
        error: 'Invalid action',
        validActions: Object.keys(actions).filter(k => typeof actions[k] === 'function')
      });
    }

    console.log(`🎯 Applying action: ${actionName}`, parameters);

    // Execute action
    let result;
    switch (actionName) {
      case 'applyPriceOverride':
        result = await actions.applyPriceOverride(parameters.roomId, parameters.date, parameters.newPrice);
        break;
      case 'adjustRateClamp':
        result = await actions.adjustRateClamp(parameters.roomType, parameters.clampType, parameters.newValue, parameters.startDate, parameters.endDate);
        break;
      case 'applyTemporaryPricing':
        result = await actions.applyTemporaryPricing(parameters.roomPricing, parameters.startDate, parameters.endDate, parameters.reason);
        break;
      case 'applyPriceIncrease':
        result = await actions.applyPriceIncrease(parameters.roomTypes, parameters.percentage, parameters.scope);
        break;
      case 'updateCompetitorDifferential':
        result = await actions.updateCompetitorDifferential(parameters.competitorName, parameters.newDifferential);
        break;
      case 'updateCompetitorWeight':
        result = await actions.updateCompetitorWeight(parameters.competitorName, parameters.newWeight);
        break;
      case 'applyWeekendRateIncrease':
        result = await actions.applyWeekendRateIncrease(parameters.roomTypes, parameters.percentage, parameters.scope);
        break;
      default:
        result = await actions[actionName](...Object.values(parameters));
    }

    // Create audit entry using the utility function
    const actionProposal = { actionName, parameters, description: `${actionName} action` };
    const auditEntry = createAuditEntry(
      actionProposal,
      result,
      operatorName || operator || 'system',
      prompt || `Action: ${actionName}`
    );

    // Save audit using the utility function
    const saved = await saveAuditEntry(auditEntry);
    if (!saved) {
      console.warn('Failed to persist audit entry');
    }

    // Also log to agent for in-memory tracking
    agent.logAudit(auditEntry);

    res.json({
      success: result.success,
      message: result.message,
      data: result.data,
      audit: auditEntry
    });

  } catch (err) {
    console.error('Apply error:', err);
    res.status(500).json({ error: 'Failed to apply action', details: err.message });
  }
});

/**
 * GET /api/copilot/dashboard
 * Get dashboard data with metrics, suggestions, and recent actions
 */
router.get('/dashboard', async (req, res) => {
  try {
    const roomsData = dataLoader.rooms || [];
    const competitors = dataLoader.competitors || [];
    const reservations = dataLoader.reservations || [];

    // Enrich rooms using utility functions
    const enrichedRooms = roomsData.map(room => {
      const type = room.room_type || room['Room Type'];
      const basePrice = room.base_price || room['Base Price'] || 150;
      const totalRooms = room.total_rooms || room['Total Rooms'] || 10;

      // Use revenueCalculations for occupancy
      const occupancyData = calculateOccupancy(reservations, type, totalRooms);

      // Use competitor pricing for analysis
      const pricingRec = generatePricingRecommendation(type, basePrice, competitors, occupancyData.rate);

      return {
        id: type.toLowerCase().replace(/\s+/g, '-'),
        name: type,
        currentPrice: basePrice,
        occupancy: occupancyData.rate,
        occupancyStatus: occupancyData.status,
        competitorAvg: pricingRec.competitorAvg,
        totalRooms,
        bookedRooms: occupancyData.bookedRooms,
        recommendation: pricingRec
      };
    });

    // Calculate overall metrics
    const totalRooms = enrichedRooms.reduce((sum, r) => sum + r.totalRooms, 0);
    const totalBooked = enrichedRooms.reduce((sum, r) => sum + r.bookedRooms, 0);
    const avgPrice = enrichedRooms.length > 0
      ? enrichedRooms.reduce((sum, r) => sum + r.currentPrice, 0) / enrichedRooms.length
      : 0;
    const occupancyRate = totalRooms > 0 ? totalBooked / totalRooms : 0;

    // Calculate revenue metrics
    const revenueData = calculateRevenue(reservations);

    // Generate suggestions using competitor-based pricing
    const suggestions = enrichedRooms
      .filter(room => room.recommendation.action !== 'maintain')
      .map(room => {
        const rec = room.recommendation;
        const impact = estimateRevenueImpact(
          room.currentPrice,
          rec.suggestedPrice,
          room.occupancy,
          room.totalRooms,
          30
        );

        return {
          id: room.id,
          room: room.name,
          current: room.currentPrice,
          suggested: rec.suggestedPrice,
          change: rec.priceChange,
          occupancy: Math.round(room.occupancy * 100) + '%',
          competitorAvg: rec.competitorAvg,
          reasoning: rec.reasoning,
          impact: {
            revenueDelta: impact.revenueDelta,
            riskLevel: impact.riskLevel
          }
        };
      });

    // Recent actions from audit log
    const auditLog = await fs.readFile(AUDIT_PATH, 'utf8').then(d => JSON.parse(d)).catch(() => []);
    const recentActions = auditLog.slice(-5).reverse().map(entry => ({
      time: entry.time,
      operator: entry.operatorName || entry.operator,
      action: entry.intent,
      summary: entry.applied?.[0]?.message || 'Action applied'
    }));

    // Build roomDetails with effectivePrice for frontend Dashboard
    const roomDetails = enrichedRooms.map(r => ({
      id: r.id,
      name: r.name,
      currentPrice: r.currentPrice,
      effectivePrice: r.recommendation?.suggestedPrice || r.currentPrice,
      occupancy: Math.round(r.occupancy * 100),
      occupancyStatus: r.occupancyStatus,
      competitorAvg: r.competitorAvg,
      totalRooms: r.totalRooms,
      bookedRooms: r.bookedRooms
    }));

    res.json({
      ok: true,
      metrics: {
        avgDailyRate: Math.round(avgPrice),
        occupancy: Math.round(occupancyRate * 100),
        revPAR: Math.round(avgPrice * occupancyRate),
        totalRooms,
        totalBooked,
        totalRevenue: revenueData.totalRevenue,
        bookingCount: revenueData.bookingCount
      },
      suggestions,
      rooms: enrichedRooms.map(r => ({
        id: r.id,
        name: r.name,
        currentPrice: r.currentPrice,
        occupancy: r.occupancy,
        occupancyStatus: r.occupancyStatus,
        competitorAvg: r.competitorAvg,
        totalRooms: r.totalRooms,
        bookedRooms: r.bookedRooms
      })),
      roomDetails,
      recentActions
    });

  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Failed to load dashboard', details: err.message });
  }
});
function buildSystemPrompt(contextData) {
  const now = new Date();
  const todayISO = now.toISOString().split('T')[0];
  const dateStr = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  // Build room inventory summary
  const roomSummary = (contextData.rooms || []).map(r => {
    const type = r.room_type || r['Room Type'];
    const total = r.total_rooms || r['Total Rooms'] || 0;
    const price = r.base_price || r['Base Price'] || 0;
    return `${type}: ${total} rooms at $${price}`;
  }).join(', ');

  // Calculate total rooms
  const totalRooms = (contextData.rooms || []).reduce((sum, r) =>
    sum + (parseInt(r.total_rooms || r['Total Rooms']) || 0), 0) || 33;

  // Count today's check-ins
  const todayCheckIns = (contextData.reservations || []).filter(r => {
    const checkIn = r.check_in_date || r['Check In Date'];
    return checkIn === todayISO;
  }).length;

  // Calculate today's occupancy
  const occupiedToday = (contextData.reservations || []).filter(r => {
    const checkIn = r.check_in_date || r['Check In Date'];
    const checkOut = r.check_out_date || r['Check Out Date'];
    const status = (r.Status || r.status || '').toLowerCase();
    return checkIn <= todayISO && checkOut > todayISO &&
           (status === 'confirmed' || status === 'in-house');
  }).length;

  // Build competitor summary
  const competitorSummary = (contextData.competitors || []).slice(0, 5).map(c => {
    const name = c.competitor_name || c['Competitor Name'];
    const price = c.avg_price || c['Avg Price'];
    return `${name}: $${price}`;
  }).join(', ');

  // Build reservation data by date for any date queries
  const reservationsByDate = {};
  (contextData.reservations || []).forEach(r => {
    const checkIn = r.check_in_date || r['Check In Date'];
    const checkOut = r.check_out_date || r['Check Out Date'];
    const roomType = r.room_type || r['Room Type'];
    const guest = r.guest_name || r['Guest Name'] || 'Guest';
    const status = r.Status || r.status || 'confirmed';

    if (checkIn) {
      if (!reservationsByDate[checkIn]) reservationsByDate[checkIn] = [];
      reservationsByDate[checkIn].push({ type: 'check-in', roomType, guest, status });
    }
    if (checkOut) {
      if (!reservationsByDate[checkOut]) reservationsByDate[checkOut] = [];
      reservationsByDate[checkOut].push({ type: 'check-out', roomType, guest, status });
    }
  });

  // Format upcoming reservations (next 14 days)
  const upcomingDates = [];
  for (let i = 0; i < 14; i++) {
    const date = new Date(now);
    date.setDate(date.getDate() + i);
    const dateKey = date.toISOString().split('T')[0];
    const dayReservations = reservationsByDate[dateKey] || [];
    if (dayReservations.length > 0) {
      const checkIns = dayReservations.filter(r => r.type === 'check-in').length;
      const checkOuts = dayReservations.filter(r => r.type === 'check-out').length;
      upcomingDates.push(`${dateKey}: ${checkIns} check-ins, ${checkOuts} check-outs`);
    }
  }

  // Full reservation list for detailed queries
  const allReservations = (contextData.reservations || []).slice(0, 50).map(r => {
    const checkIn = r.check_in_date || r['Check In Date'];
    const checkOut = r.check_out_date || r['Check Out Date'];
    const roomType = r.room_type || r['Room Type'];
    const guest = r.guest_name || r['Guest Name'] || 'Guest';
    const status = r.Status || r.status || 'confirmed';
    return `${guest} | ${roomType} | ${checkIn} to ${checkOut} | ${status}`;
  }).join('\n');

  return `You are an AI hotel revenue assistant for Lily Hall Hotel. You are connected to the hotel's LIVE database via agentic flow.

=== TODAY'S DATE ===
${dateStr} (${todayISO})

=== CRITICAL RULES - READ CAREFULLY ===
1. You ARE CONNECTED to live data - NEVER say "I don't have access" or "I can't see data for that date"
2. For ANY date query (today, tomorrow, next week, specific dates), you HAVE the data - respond with it
3. ALWAYS provide specific numbers, names, and details from the data below
4. If asked about a date, calculate occupancy/check-ins from the reservation data
5. This is an AGENTIC FLOW - you have full data access, act like it

=== LIVE HOTEL DATA ===

ROOM INVENTORY (Total: ${totalRooms} rooms):
${roomSummary || 'Bernard: 8 rooms, LaRua: 6 rooms, Santiago: 10 rooms, Pilar: 5 rooms, Mariana: 4 rooms'}

TODAY'S METRICS (${todayISO}):
- Check-ins today: ${todayCheckIns}
- Rooms occupied: ${occupiedToday}/${totalRooms} (${Math.round(occupiedToday/totalRooms*100)}%)
- Total reservations in system: ${contextData.reservations?.length || 0}

UPCOMING 14 DAYS ACTIVITY:
${upcomingDates.length > 0 ? upcomingDates.join('\n') : 'No upcoming reservations in next 14 days'}

ALL RESERVATIONS (for any date query):
${allReservations || 'No reservations in system'}

COMPETITOR PRICING:
${competitorSummary || 'Hilton: $225, Margaritaville: $190, Hampton Inn: $165'}

=== HOW TO HANDLE DATE QUERIES ===
When user asks about ANY date (e.g., "tomorrow", "Dec 25", "next Friday"):
1. Parse the date they're asking about
2. Look up reservations for that date in the data above
3. Calculate check-ins, check-outs, occupancy
4. Respond with SPECIFIC data - never say "I don't have that data"

Example: "How many check-ins tomorrow?"
→ Look at tomorrow's date in reservations, count check-ins, respond with number

=== RESPONSE GUIDELINES ===

For INFORMATION queries (answer immediately with data):
- "What is...", "How many...", "Show me...", "Compare...", "Who is checking in..."
- Calculate from the data and respond with specific numbers and names

For ACTION requests (require approval):
- "Increase price...", "Set discount...", "Apply promotion..."
- Propose the action with before/after and ask for approval

=== AVAILABLE ACTIONS ===
1. applyPriceOverride - Set specific price for room/date
2. applyTemporaryPricing - Time-limited discounts/increases
3. adjustRateClamp - Set floor/ceiling prices
4. applyPriceIncrease - Percentage-based changes
5. updateCompetitorDifferential - Position vs competitors

=== DURATION PARSING (CRITICAL) ===
When user specifies time periods:
- "2 weeks" = 14 days (NOT 1 hour)
- "1 month" = 30 days
- "weekend" = Friday to Sunday
- "flash sale" = 2-4 hours
ALWAYS confirm the duration in your response.

Be concise, data-driven, and helpful. You HAVE the data - use it!`;
}

function buildMessages(history, currentPrompt) {
  const messages = [];
  if (history && Array.isArray(history)) {
    for (const msg of history.slice(-10)) {
      messages.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content || msg.text || ''
      });
    }
  }
  messages.push({ role: 'user', content: currentPrompt });
  return messages;
}


router.post('/llm', (req, res, next) => {
  // Redirect to chat endpoint
  router.handle({ ...req, url: '/chat', method: 'POST' }, res, next);
});

router.get('/dashboard/current-suggestions', (req, res, next) => {
  router.handle({ ...req, url: '/dashboard', method: 'GET' }, res, next);
});

// Direct routes for frontend compatibility (Calendar page expects these)
router.get('/rooms', (req, res) => {
  try {
    const rooms = dataLoader.rooms || [];
    res.json(rooms);
  } catch (err) {
    console.error('Failed to load rooms:', err);
    res.status(500).json({ error: 'Failed to load rooms' });
  }
});

router.get('/reservations', (req, res) => {
  try {
    const reservations = dataLoader.reservations || [];
    res.json({
      success: true,
      data: reservations,
      count: reservations.length
    });
  } catch (err) {
    console.error('Failed to load reservations:', err);
    res.status(500).json({ error: 'Failed to load reservations' });
  }
});

module.exports = router;
