const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');
const agent = require('../copilot/agent');
const { validateString, validateObject, validateActionName, sanitizeInput } = require('../middleware/validation');
const AUDIT_PATH = path.resolve(__dirname, '../data/audit.json');

// Execute an approved action
router.post('/execute', async (req, res) => {
  try {
    const { actionName, parameters, operator, operatorName, prompt } = req.body;
    
    // Validate required fields
    if (!actionName || !parameters) {
      return res.status(400).json({ error: 'Missing actionName or parameters' });
    }
    
    const actionValidation = validateString(actionName, 'actionName', 1, 100);
    if (!actionValidation.valid) {
      return res.status(400).json({ error: actionValidation.error });
    }
    
    const actionNameValidation = validateActionName(actionName);
    if (!actionNameValidation.valid) {
      return res.status(400).json({ error: actionNameValidation.error });
    }
    
    const paramsValidation = validateObject(parameters, 'parameters');
    if (!paramsValidation.valid) {
      return res.status(400).json({ error: paramsValidation.error });
    }
    
    if (operator) {
      const operatorValidation = validateString(operator, 'operator', 1, 200);
      if (!operatorValidation.valid) {
        return res.status(400).json({ error: operatorValidation.error });
      }
    }
    
    if (prompt) {
      const promptValidation = validateString(prompt, 'prompt', 1, 5000);
      if (!promptValidation.valid) {
        return res.status(400).json({ error: promptValidation.error });
      }
    }
    
    // Import actions module
    const actions = require('../copilot/actions');
    
    // Verify action exists
    if (typeof actions[actionName] !== 'function') {
      return res.status(400).json({ 
        error: 'Invalid action',
        message: `Action "${actionName}" is not recognized`,
        validActions: Object.keys(actions).filter(key => typeof actions[key] === 'function')
      });
    }
    
    console.log(`🎯 Executing action: ${actionName}`, parameters);
    
    // Execute the action with proper parameter mapping
    let result;
    try {
      switch (actionName) {
        case 'applyPriceOverride':
          result = await actions.applyPriceOverride(parameters.roomId, parameters.date, parameters.newPrice);
          break;
        case 'adjustRateClamp':
          result = await actions.adjustRateClamp(parameters.roomType, parameters.clampType, parameters.newValue, parameters.startDate, parameters.endDate);
          break;
        case 'updateCompetitorWeight':
          result = await actions.updateCompetitorWeight(parameters.competitorName, parameters.newWeight);
          break;
        case 'updateCompetitorDifferential':
          result = await actions.updateCompetitorDifferential(parameters.competitorName, parameters.newDifferential);
          break;
        case 'applyPriceIncrease':
          result = await actions.applyPriceIncrease(parameters.roomTypes, parameters.percentage, parameters.scope);
          break;
        case 'applyWeekendRateIncrease':
          result = await actions.applyWeekendRateIncrease(parameters.roomTypes, parameters.percentage, parameters.scope);
          break;
        case 'applyTemporaryPricing':
          result = await actions.applyTemporaryPricing(parameters.roomPricing, parameters.startDate, parameters.endDate, parameters.reason);
          break;
        default:
          throw new Error(`Unknown action: ${actionName}`);
      }
    } catch (error) {
      console.error('Action execution error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to execute action',
        message: error.message
      });
    }
    
    // Create audit entry
    const auditEntry = {
      time: new Date().toISOString(),
      operator: operator || 'system@hotel.com',
      operatorName: operatorName || (operator || 'System User'),
      prompt: prompt || `Direct action: ${actionName}`,
      intent: actionName,
      approvals: [{
        actionName,
        parameters,
        approved: true,
        timestamp: new Date().toISOString()
      }],
      applied: [{
        success: result.success,
        message: result.message,
        data: result.data,
        actionName,
        parameters,
        timestamp: new Date().toISOString()
      }],
      isTemporary: actionName === 'applyTemporaryPricing'
    };
    
    // Save to audit log
    try {
      const auditLog = await fs.readFile(AUDIT_PATH, 'utf8')
        .then(d => JSON.parse(d))
        .catch(() => []);
      auditLog.push(auditEntry);
      await fs.writeFile(AUDIT_PATH, JSON.stringify(auditLog, null, 2), 'utf8');
      console.log('✓ Audit log updated');
    } catch (auditErr) {
      console.error('⚠️ Audit log write failed:', auditErr);
    }
    
    agent.logAudit(auditEntry);
    
    res.json({
      success: result.success,
      message: result.message,
      data: result.data,
      audit: auditEntry
    });
    
  } catch (err) {
    console.error('❌ Action execution error:', err);
    res.status(500).json({
      error: 'Failed to execute action',
      details: err.message,
      stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
  }
});

// Get action configuration
router.get('/config', async (req, res) => {
  try {
    const actions = require('../copilot/actions');
    const config = await actions.getActionConfig();
    
    res.json({
      success: true,
      data: config,
      summary: {
        totalOverrides: config.overrides?.length || 0,
        totalClamps: config.clamps?.length || 0,
        activeWeights: config.weights?.length || 0,
        activeDifferentials: config.differentials?.length || 0
      }
    });
  } catch (err) {
    console.error('Failed to load action config:', err);
    res.status(500).json({ error: 'Failed to load action configuration' });
  }
});

module.exports = router;