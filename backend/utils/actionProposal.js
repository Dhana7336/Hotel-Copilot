/**
 * Action Proposal Builder
 * Creates intelligent, data-driven action proposals for hotel pricing
 */

const {
  calculateOccupancy,
  calculateCompetitorAverage,
  suggestOptimalPrice,
  estimateRevenueImpact,
  findUnderperformingRooms
} = require('./revenueCalculations');
const { parseDateReference, formatDate, getToday } = require('./dateUtils');

/**
 * Build an action proposal from user intent and context
 * @param {string} prompt - User's natural language request
 * @param {object} context - { rooms, competitors, reservations }
 * @returns {object} Action proposal
 */
function buildActionProposal(prompt, context = {}) {
  const { rooms = [], competitors = [], reservations = [] } = context;
  const lower = prompt.toLowerCase();

  // Detect intent type
  const intent = detectIntent(lower);

  // Route to appropriate handler
  switch (intent.type) {
    case 'price_override':
      return buildPriceOverrideProposal(lower, rooms, competitors, reservations);
    case 'temporary_pricing':
      return buildTemporaryPricingProposal(lower, rooms, competitors, reservations);
    case 'rate_clamp':
      return buildRateClampProposal(lower, rooms);
    case 'price_increase':
      return buildPriceIncreaseProposal(lower, rooms, competitors, reservations);
    case 'competitor_adjustment':
      return buildCompetitorAdjustmentProposal(lower, competitors);
    case 'analysis':
      return buildAnalysisResponse(lower, rooms, competitors, reservations);
    default:
      return buildHelpResponse();
  }
}

/**
 * Detect user intent from prompt
 */
function detectIntent(lower) {
  // Temporary/flash pricing - match duration patterns like "2-week", "2 week", "for 2 weeks"
  if (lower.match(/\b(temporary|temp|flash|promotion|promo)\b/) ||
      lower.match(/\d+[- ]?(hour|day|week|month)s?\b/) ||
      lower.match(/\bfor\s+\d+\s+(hour|day|week|month)s?\b/) ||
      lower.match(/\b(today only|weekend|month-long|week-long)\b/) ||
      (lower.includes('discount') && (lower.match(/\d+[- ]?(week|day|month)s?\b/) || lower.includes('today')))) {
    return { type: 'temporary_pricing' };
  }

  // Price override (specific price for specific room/date)
  if (lower.match(/\b(set|change|override).*\$?\d+/) ||
      lower.match(/\$\d+.*\b(for|on|to)\b/)) {
    return { type: 'price_override' };
  }

  // Rate clamp (floor/ceiling)
  if (lower.match(/\b(floor|ceiling|minimum|maximum|min|max|cap)\b/)) {
    return { type: 'rate_clamp' };
  }

  // Price increase/decrease
  if (lower.match(/\b(increase|raise|boost|decrease|lower|reduce).*price/i) ||
      lower.match(/\d+%\s*(increase|raise|off|discount)/)) {
    return { type: 'price_increase' };
  }

  // Competitor-based pricing
  if (lower.match(/\b(competitor|competition|market|versus|vs|below|above)\b/)) {
    return { type: 'competitor_adjustment' };
  }

  // Analysis queries
  if (lower.match(/\b(how|what|why|which|show|tell|analyze|performance|occupancy|revenue|underperform)/)) {
    return { type: 'analysis' };
  }

  return { type: 'unknown' };
}

/**
 * Extract room type from prompt
 */
function extractRoomType(lower, rooms) {
  const roomKeywords = ['standard', 'deluxe', 'executive', 'premium', 'presidential', 'suite', 'bernard', 'larua', 'santiago', 'pilar', 'mariana'];

  for (const keyword of roomKeywords) {
    if (lower.includes(keyword)) {
      // Find matching room in data
      const match = rooms.find(r => {
        const type = (r.room_type || r['Room Type'] || '').toLowerCase();
        return type.includes(keyword);
      });
      if (match) {
        return match.room_type || match['Room Type'];
      }
      // Return capitalized version if no match
      return keyword.charAt(0).toUpperCase() + keyword.slice(1) + (keyword.includes('suite') ? '' : ' Room');
    }
  }

  // Default to first room or Standard
  return rooms[0]?.room_type || rooms[0]?.['Room Type'] || 'Standard Room';
}

/**
 * Extract price from prompt
 */
function extractPrice(lower) {
  const priceMatch = lower.match(/\$(\d+)/);
  if (priceMatch) return parseInt(priceMatch[1]);

  const numMatch = lower.match(/(\d+)\s*(dollar|usd)?/);
  if (numMatch && parseInt(numMatch[1]) > 50) return parseInt(numMatch[1]);

  return null;
}

/**
 * Extract percentage from prompt
 */
function extractPercentage(lower) {
  const match = lower.match(/(\d+)\s*%/);
  return match ? parseInt(match[1]) : null;
}

/**
 * Build price override proposal
 */
function buildPriceOverrideProposal(lower, rooms, competitors, reservations) {
  const roomType = extractRoomType(lower, rooms);
  const newPrice = extractPrice(lower);
  const dateRef = parseDateReference(lower);

  // Get current room data
  const room = rooms.find(r => (r.room_type || r['Room Type']) === roomType);
  const currentPrice = room ? parseFloat(room.base_price || room['Base Price'] || 150) : 150;
  const totalRooms = room ? parseInt(room.total_rooms || room['Total Rooms'] || 10) : 10;

  // Calculate current occupancy
  const occupancy = calculateOccupancy(reservations, roomType, totalRooms, dateRef.date);
  const competitorData = calculateCompetitorAverage(competitors, roomType);

  // If no price specified, suggest optimal price
  const targetPrice = newPrice || suggestOptimalPrice(
    { base_price: currentPrice },
    occupancy.rate,
    competitorData.average || currentPrice
  ).suggestedPrice;

  // Estimate impact
  const impact = estimateRevenueImpact(currentPrice, targetPrice, occupancy.rate, totalRooms, 30);

  return {
    actionName: 'applyPriceOverride',
    parameters: {
      roomId: roomType.toLowerCase().replace(/\s+/g, '-'),
      date: dateRef.date,
      newPrice: targetPrice
    },
    description: `Set ${roomType} to $${targetPrice} on ${dateRef.label}`,
    reasoning: `Current price: $${currentPrice}. Occupancy: ${occupancy.percentage}%. Competitor avg: $${competitorData.average || 'N/A'}. Projected revenue impact: ${impact.revenueDeltaPct > 0 ? '+' : ''}${impact.revenueDeltaPct}%`,
    confidence: newPrice ? 0.9 : 0.75,
    impact: {
      currentPrice,
      newPrice: targetPrice,
      priceChange: `${impact.priceChange > 0 ? '+' : ''}${impact.priceChange}%`,
      projectedRevenueDelta: `${impact.revenueDeltaPct > 0 ? '+' : ''}$${impact.revenueDelta}`,
      riskLevel: impact.riskLevel
    },
    requiresApproval: true
  };
}

/**
 * Parse duration from user text - CRITICAL: weeks/days take priority over hours
 * @param {string} text - User input text
 * @returns {object} { hours, label }
 */
function parseDuration(text) {
  const lower = text.toLowerCase();

  // PRIORITY 1: Months (30 days) - also match "month-long"
  const monthMatch = lower.match(/(\d+)[- ]?months?/) || lower.match(/month[- ]?long/);
  if (monthMatch) {
    const months = monthMatch[1] ? parseInt(monthMatch[1]) : 1;
    return {
      hours: months * 30 * 24,
      label: `${months} month${months > 1 ? 's' : ''}`,
      days: months * 30
    };
  }

  // PRIORITY 2: Weeks (MUST be 7 days per week)
  const weekMatch = lower.match(/(\d+)[- ]?weeks?/);
  if (weekMatch) {
    const weeks = parseInt(weekMatch[1]);
    return {
      hours: weeks * 7 * 24,
      label: `${weeks} week${weeks > 1 ? 's' : ''}`,
      days: weeks * 7
    };
  }

  // PRIORITY 3: Days
  const dayMatch = lower.match(/(\d+)[- ]?days?/);
  if (dayMatch) {
    const days = parseInt(dayMatch[1]);
    return {
      hours: days * 24,
      label: `${days} day${days > 1 ? 's' : ''}`,
      days: days
    };
  }

  // PRIORITY 4: Hours (ONLY if explicitly mentioned)
  const hourMatch = lower.match(/(\d+)[- ]?hours?/);
  if (hourMatch) {
    const hours = parseInt(hourMatch[1]);
    return {
      hours: hours,
      label: `${hours} hour${hours > 1 ? 's' : ''}`,
      days: 0
    };
  }

  // Check for common patterns
  if (lower.includes('weekend')) {
    return { hours: 48, label: 'weekend (2 days)', days: 2 };
  }
  if (lower.includes('today only') || lower.includes('today')) {
    return { hours: 24, label: 'today', days: 1 };
  }
  if (lower.includes('flash')) {
    return { hours: 4, label: '4 hours (flash sale)', days: 0 };
  }

  // DEFAULT: 14 days (2 weeks) - NOT 1 hour!
  return { hours: 14 * 24, label: '2 weeks', days: 14 };
}

/**
 * Build temporary pricing proposal
 */
function buildTemporaryPricingProposal(lower, rooms, competitors, reservations) {
  const roomType = extractRoomType(lower, rooms);
  const percentage = extractPercentage(lower);
  const explicitPrice = extractPrice(lower);

  // Get current room data
  const room = rooms.find(r => (r.room_type || r['Room Type']) === roomType);
  const currentPrice = room ? parseFloat(room.base_price || room['Base Price'] || 150) : 150;
  const totalRooms = room ? parseInt(room.total_rooms || room['Total Rooms'] || 10) : 10;

  // Parse duration using the new function - CRITICAL FIX
  const duration = parseDuration(lower);
  const durationHours = duration.hours;
  const durationLabel = duration.label;

  // Suppress unused variable warnings
  void competitors;

  // Calculate new price
  let newPrice = currentPrice;
  const isDiscount = lower.includes('discount') || lower.includes('off') || lower.includes('decrease') || lower.includes('lower');

  if (explicitPrice) {
    newPrice = explicitPrice;
  } else if (percentage) {
    newPrice = isDiscount
      ? Math.round(currentPrice * (1 - percentage / 100))
      : Math.round(currentPrice * (1 + percentage / 100));
  } else {
    // Default 10% adjustment
    newPrice = isDiscount
      ? Math.round(currentPrice * 0.9)
      : Math.round(currentPrice * 1.1);
  }

  // Calculate dates
  const now = new Date();
  const startDate = now.toISOString();
  const endDate = new Date(now.getTime() + durationHours * 60 * 60 * 1000).toISOString();

  const occupancy = calculateOccupancy(reservations, roomType, totalRooms);
  const reason = isDiscount ? `${durationLabel} flash sale` : `${durationLabel} surge pricing`;

  return {
    actionName: 'applyTemporaryPricing',
    parameters: {
      roomPricing: [{
        roomType,
        currentPrice,
        newPrice
      }],
      startDate,
      endDate,
      reason
    },
    description: `Apply ${reason}: ${roomType} $${currentPrice} → $${newPrice}`,
    reasoning: `Temporary ${isDiscount ? 'discount' : 'increase'} for ${durationLabel}. Current occupancy: ${occupancy.percentage}%. Will auto-revert after ${durationLabel}.`,
    confidence: 0.85,
    impact: {
      currentPrice,
      newPrice,
      duration: durationLabel,
      autoRevert: true
    },
    requiresApproval: true
  };
}

/**
 * Build rate clamp proposal
 */
function buildRateClampProposal(lower, rooms) {
  const roomType = extractRoomType(lower, rooms);
  const price = extractPrice(lower);
  const dateRef = parseDateReference(lower);

  const isFloor = lower.includes('floor') || lower.includes('minimum') || lower.includes('min');
  const clampType = isFloor ? 'floor' : 'ceiling';

  // Get current room data
  const room = rooms.find(r => (r.room_type || r['Room Type']) === roomType);
  const currentPrice = room ? parseFloat(room.base_price || room['Base Price'] || 150) : 150;

  // Default values if not specified
  const clampValue = price || (isFloor ? Math.round(currentPrice * 0.85) : Math.round(currentPrice * 1.25));

  // Calculate date range
  let startDate = getToday();
  let endDate = getToday();
  if (dateRef.type === 'range') {
    startDate = dateRef.startDate;
    endDate = dateRef.endDate;
  } else {
    // Default to 7 days
    const end = new Date();
    end.setDate(end.getDate() + 7);
    endDate = end.toISOString().split('T')[0];
  }

  return {
    actionName: 'adjustRateClamp',
    parameters: {
      roomType,
      clampType,
      newValue: clampValue,
      startDate,
      endDate
    },
    description: `Set ${clampType === 'floor' ? 'minimum' : 'maximum'} price of $${clampValue} for ${roomType}`,
    reasoning: `${clampType === 'floor' ? 'Protect revenue with a minimum price' : 'Stay competitive with a price cap'}. Effective ${formatDate(startDate)} to ${formatDate(endDate)}.`,
    confidence: price ? 0.88 : 0.72,
    impact: {
      clampType,
      clampValue,
      currentPrice,
      dateRange: `${formatDate(startDate)} - ${formatDate(endDate)}`
    },
    requiresApproval: true
  };
}

/**
 * Build price increase/decrease proposal
 */
function buildPriceIncreaseProposal(lower, rooms, competitors, reservations) {
  const percentage = extractPercentage(lower) || 10;
  const isDecrease = lower.includes('decrease') || lower.includes('lower') || lower.includes('reduce') || lower.includes('discount');

  // Determine which room types
  let targetRooms = [];
  const roomKeywords = ['standard', 'deluxe', 'executive', 'premium', 'presidential', 'suite', 'all'];

  for (const keyword of roomKeywords) {
    if (lower.includes(keyword)) {
      if (keyword === 'all') {
        targetRooms = rooms.map(r => r.room_type || r['Room Type']);
        break;
      }
      const match = rooms.find(r => {
        const type = (r.room_type || r['Room Type'] || '').toLowerCase();
        return type.includes(keyword);
      });
      if (match) {
        targetRooms.push(match.room_type || match['Room Type']);
      }
    }
  }

  if (targetRooms.length === 0) {
    // Default to premium rooms for increases, standard for decreases
    targetRooms = isDecrease
      ? rooms.filter(r => (r.room_type || r['Room Type'] || '').toLowerCase().includes('standard')).map(r => r.room_type || r['Room Type'])
      : rooms.filter(r => (r.room_type || r['Room Type'] || '').toLowerCase().includes('suite')).map(r => r.room_type || r['Room Type']);

    if (targetRooms.length === 0) {
      targetRooms = [rooms[0]?.room_type || rooms[0]?.['Room Type'] || 'Standard Room'];
    }
  }

  // Determine scope
  let scope = 'all';
  if (lower.includes('weekend')) scope = 'weekend';
  if (lower.includes('weekday')) scope = 'weekday';

  // Calculate impact for first room
  const firstRoom = rooms.find(r => (r.room_type || r['Room Type']) === targetRooms[0]);
  const currentPrice = firstRoom ? parseFloat(firstRoom.base_price || firstRoom['Base Price'] || 150) : 150;
  const newPrice = isDecrease
    ? Math.round(currentPrice * (1 - percentage / 100))
    : Math.round(currentPrice * (1 + percentage / 100));

  return {
    actionName: 'applyPriceIncrease',
    parameters: {
      roomTypes: targetRooms,
      percentage: isDecrease ? -percentage : percentage,
      scope
    },
    description: `${isDecrease ? 'Decrease' : 'Increase'} ${targetRooms.join(', ')} by ${percentage}%`,
    reasoning: `Apply ${percentage}% ${isDecrease ? 'reduction' : 'increase'} to ${targetRooms.length} room type(s) for ${scope} pricing.`,
    confidence: 0.82,
    impact: {
      roomTypes: targetRooms,
      percentageChange: `${isDecrease ? '-' : '+'}${percentage}%`,
      scope,
      example: `${targetRooms[0]}: $${currentPrice} → $${newPrice}`
    },
    requiresApproval: true
  };
}

/**
 * Build competitor adjustment proposal
 */
function buildCompetitorAdjustmentProposal(lower, competitors) {
  const amount = extractPrice(lower) || extractPercentage(lower) || 10;
  const isBelow = lower.includes('below') || lower.includes('under') || lower.includes('undercut');

  // Extract competitor name
  let competitorName = 'Market Average';
  const competitorNames = competitors.map(c => (c.competitor_name || c['Competitor Name'] || '').toLowerCase());
  for (const name of competitorNames) {
    if (name && lower.includes(name.split(' ')[0])) {
      const comp = competitors.find(c => (c.competitor_name || c['Competitor Name'] || '').toLowerCase() === name);
      competitorName = comp?.competitor_name || comp?.['Competitor Name'] || name;
      break;
    }
  }

  return {
    actionName: 'updateCompetitorDifferential',
    parameters: {
      competitorName,
      newDifferential: isBelow ? -amount : amount
    },
    description: `Position pricing $${amount} ${isBelow ? 'below' : 'above'} ${competitorName}`,
    reasoning: `Adjust competitive positioning to be ${isBelow ? 'more aggressive' : 'more premium'} relative to ${competitorName}.`,
    confidence: 0.78,
    impact: {
      competitor: competitorName,
      differential: `${isBelow ? '-' : '+'}$${amount}`,
      positioning: isBelow ? 'value' : 'premium'
    },
    requiresApproval: true
  };
}

/**
 * Build analysis response (no action needed)
 */
function buildAnalysisResponse(lower, rooms, competitors, reservations) {
  // Find underperforming rooms
  const enrichedRooms = rooms.map(room => {
    const roomType = room.room_type || room['Room Type'];
    const totalRooms = parseInt(room.total_rooms || room['Total Rooms'] || 10);
    const occupancy = calculateOccupancy(reservations, roomType, totalRooms);
    return {
      ...room,
      occupancy: occupancy.rate
    };
  });

  const underperforming = findUnderperformingRooms(enrichedRooms, 0.5);

  let analysisText = '';
  if (underperforming.length > 0) {
    analysisText = `Found ${underperforming.length} underperforming room(s):\n`;
    underperforming.forEach(r => {
      analysisText += `• ${r.roomType}: ${r.currentOccupancy}% occupancy at $${r.currentPrice} - ${r.recommendation}\n`;
    });
  } else {
    analysisText = 'All room types are performing within acceptable ranges.';
  }

  return {
    actionName: null,
    parameters: {},
    description: analysisText,
    reasoning: 'This is an analysis query - no action required.',
    confidence: 0.9,
    suggestions: underperforming.length > 0
      ? [`Try: "Lower ${underperforming[0].roomType} by 10%"`, `Try: "Apply flash sale for ${underperforming[0].roomType}"`]
      : ['Try: "Show revenue for this week"', 'Try: "Compare to competitors"']
  };
}

/**
 * Build help response
 */
function buildHelpResponse() {
  return {
    actionName: null,
    parameters: {},
    description: 'I can help you with hotel pricing. Here are some things you can ask:',
    reasoning: 'No specific action detected in your request.',
    confidence: 0.5,
    suggestions: [
      'Set Standard Room to $180 tomorrow',
      'Apply 10% discount for 5 hours',
      'Set minimum price of $150 for Deluxe',
      'Increase Executive Suite by 15%',
      'Price $20 below competitors',
      'Which rooms are underperforming?'
    ]
  };
}

module.exports = {
  buildActionProposal,
  detectIntent,
  extractRoomType,
  extractPrice,
  extractPercentage,
  parseDuration
};
