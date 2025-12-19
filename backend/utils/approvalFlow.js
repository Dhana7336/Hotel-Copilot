/**
 * Approval Flow Handler
 * Manages the simple approval workflow for pricing actions
 */

const fs = require('fs').promises;
const path = require('path');

const AUDIT_PATH = path.resolve(__dirname, '../data/audit.json');

/**
 * Pending actions store (in-memory for session)
 * In production, this would be persisted
 */
const pendingActions = new Map();

/**
 * Check if user message is an approval
 * @param {string} message - User message
 * @returns {boolean}
 */
function isApprovalMessage(message) {
  const approvalPhrases = [
    'yes', 'ok', 'okay', 'approve', 'approved', 'apply',
    'proceed', 'go ahead', 'do it', 'execute', 'confirm',
    'yes please', 'yes apply', 'apply it', 'yes do it'
  ];

  const lower = message.toLowerCase().trim();

  // Exact match or starts with approval phrase
  return approvalPhrases.some(phrase =>
    lower === phrase ||
    lower.startsWith(phrase + ' ') ||
    lower.startsWith(phrase + ',') ||
    lower.startsWith(phrase + '.')
  );
}

/**
 * Check if user message is a rejection
 * @param {string} message - User message
 * @returns {boolean}
 */
function isRejectionMessage(message) {
  const rejectionPhrases = [
    'no', 'cancel', 'reject', 'stop', 'don\'t', 'dont',
    'nevermind', 'never mind', 'abort', 'nope', 'nah'
  ];

  const lower = message.toLowerCase().trim();
  return rejectionPhrases.some(phrase => lower.startsWith(phrase));
}

/**
 * Store a pending action for approval
 * @param {string} sessionId - User session ID
 * @param {object} actionProposal - The proposed action
 */
function storePendingAction(sessionId, actionProposal) {
  pendingActions.set(sessionId, {
    ...actionProposal,
    createdAt: new Date().toISOString(),
    status: 'pending'
  });
}

/**
 * Get pending action for a session
 * @param {string} sessionId - User session ID
 * @returns {object|null}
 */
function getPendingAction(sessionId) {
  return pendingActions.get(sessionId) || null;
}

/**
 * Clear pending action for a session
 * @param {string} sessionId - User session ID
 */
function clearPendingAction(sessionId) {
  pendingActions.delete(sessionId);
}

/**
 * Find pending action from conversation history
 * @param {Array} conversationHistory - Previous messages
 * @returns {object|null}
 */
function findPendingActionFromHistory(conversationHistory) {
  if (!conversationHistory || conversationHistory.length === 0) return null;

  // Look backwards through history for last action proposal
  for (let i = conversationHistory.length - 1; i >= 0; i--) {
    const msg = conversationHistory[i];
    if (msg.role === 'assistant' && msg.actionProposal && msg.actionProposal.actionName) {
      return msg.actionProposal;
    }
  }

  return null;
}

/**
 * Process approval flow
 * @param {string} message - User message
 * @param {string} sessionId - Session ID
 * @param {Array} conversationHistory - Previous messages
 * @returns {object} Flow result
 */
function processApprovalFlow(message, sessionId, conversationHistory = []) {
  // Check for approval
  if (isApprovalMessage(message)) {
    // Look for pending action
    let pendingAction = getPendingAction(sessionId);

    // If no session-stored action, check conversation history
    if (!pendingAction) {
      pendingAction = findPendingActionFromHistory(conversationHistory);
    }

    if (pendingAction) {
      clearPendingAction(sessionId);
      return {
        type: 'APPROVAL',
        actionProposal: {
          ...pendingAction,
          requiresApproval: false // Mark as approved
        },
        message: `Approval received. Executing: ${pendingAction.description}`
      };
    }

    return {
      type: 'NO_PENDING_ACTION',
      message: 'Nothing to approve. What would you like me to do?'
    };
  }

  // Check for rejection
  if (isRejectionMessage(message)) {
    clearPendingAction(sessionId);
    return {
      type: 'REJECTION',
      message: 'Action cancelled. What else can I help you with?'
    };
  }

  // Not an approval/rejection - treat as new request
  return {
    type: 'NEW_REQUEST',
    message: null
  };
}

/**
 * Create audit entry for an executed action
 * @param {object} action - The executed action
 * @param {object} result - Execution result
 * @param {string} operator - Who approved it
 * @param {string} prompt - Original prompt
 * @returns {object} Audit entry
 */
function createAuditEntry(action, result, operator = 'system', prompt = '') {
  return {
    time: new Date().toISOString(),
    operator,
    operatorName: operator,
    prompt,
    intent: action.actionName,
    actionProposal: action,
    approvals: [{
      actionName: action.actionName,
      parameters: action.parameters,
      approved: true,
      timestamp: new Date().toISOString()
    }],
    applied: [{
      success: result.success,
      message: result.message,
      data: result.data,
      actionName: action.actionName,
      parameters: action.parameters,
      timestamp: new Date().toISOString()
    }]
  };
}

/**
 * Save audit entry to file
 * @param {object} entry - Audit entry
 */
async function saveAuditEntry(entry) {
  try {
    let auditLog = [];
    try {
      const data = await fs.readFile(AUDIT_PATH, 'utf8');
      auditLog = JSON.parse(data);
    } catch {
      // File doesn't exist or is empty
    }

    auditLog.push(entry);

    // Keep last 1000 entries
    if (auditLog.length > 1000) {
      auditLog = auditLog.slice(-1000);
    }

    await fs.writeFile(AUDIT_PATH, JSON.stringify(auditLog, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Failed to save audit entry:', err);
    return false;
  }
}

/**
 * Get recent audit entries
 * @param {number} limit - Max entries to return
 * @returns {Array}
 */
async function getRecentAuditEntries(limit = 10) {
  try {
    const data = await fs.readFile(AUDIT_PATH, 'utf8');
    const auditLog = JSON.parse(data);
    return auditLog.slice(-limit).reverse();
  } catch {
    return [];
  }
}

/**
 * Format action for user confirmation
 * @param {object} actionProposal - The proposed action
 * @returns {string} Formatted confirmation message
 */
function formatConfirmationMessage(actionProposal) {
  const { actionName, description, reasoning, impact } = actionProposal;

  let message = `**Proposed Action: ${description}**\n\n`;

  if (reasoning) {
    message += `📊 **Reasoning:** ${reasoning}\n\n`;
  }

  if (impact) {
    message += `📈 **Impact:**\n`;
    if (impact.currentPrice && impact.newPrice) {
      message += `• Price: $${impact.currentPrice} → $${impact.newPrice}\n`;
    }
    if (impact.priceChange) {
      message += `• Change: ${impact.priceChange}\n`;
    }
    if (impact.riskLevel) {
      message += `• Risk: ${impact.riskLevel}\n`;
    }
    message += '\n';
  }

  message += `Would you like me to apply this change? (yes/no)`;

  return message;
}

module.exports = {
  isApprovalMessage,
  isRejectionMessage,
  storePendingAction,
  getPendingAction,
  clearPendingAction,
  findPendingActionFromHistory,
  processApprovalFlow,
  createAuditEntry,
  saveAuditEntry,
  getRecentAuditEntries,
  formatConfirmationMessage
};
