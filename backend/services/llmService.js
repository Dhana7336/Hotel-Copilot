const https = require('https');

/**
 * LLM Service - OpenAI GPT Integration
 * Hotel revenue analysis using GPT-4.1-turbo
 */

class LLMService {
  constructor() {
    this.apiKey = process.env.OPENAI_API_KEY;
    this.model = process.env.OPENAI_MODEL || 'gpt-4-turbo';
    this.baseURL = 'api.openai.com';
  }

  /**
   * Send a prompt to OpenAI and get a response
   * @param {string} systemPrompt - System instructions for GPT
   * @param {string} userPrompt - User's question/request
   * @param {number} maxTokens - Maximum tokens in response
   * @param {Array} conversationHistory - Optional conversation history [{role, content}]
   * @returns {Promise<{ok: boolean, text: string, error?: string}>}
   */
  async chat(systemPrompt, userPrompt, maxTokens = 1024, conversationHistory = null) {
    if (!this.apiKey) {
      return {
        ok: false,
        error: 'OPENAI_API_KEY not configured. Set environment variable to enable AI features.'
      };
    }

    // Build messages array with conversation history if provided
    const messages = [
      {
        role: 'system',
        content: systemPrompt
      }
    ];

    // Add conversation history (excluding the current user message which is in userPrompt)
    if (conversationHistory && Array.isArray(conversationHistory) && conversationHistory.length > 0) {
      // Add all but the last message (which is the current prompt)
      const history = conversationHistory.slice(0, -1);
      messages.push(...history);
    }

    // Add current user message
    messages.push({
      role: 'user',
      content: userPrompt
    });

    const body = JSON.stringify({
      model: this.model,
      max_tokens: maxTokens,
      messages: messages,
      temperature: 0.3
    });

    const options = {
      hostname: this.baseURL,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`
      }
    };

    return new Promise((resolve, reject) => {
      const request = https.request(options, (response) => {
        let data = '';

        response.on('data', chunk => {
          data += chunk;
        });

        response.on('end', () => {
          try {
            const parsed = JSON.parse(data);

            if (response.statusCode !== 200) {
              console.error('OpenAI API error:', parsed);
              resolve({
                ok: false,
                error: parsed.error?.message || `OpenAI API returned status ${response.statusCode}`
              });
              return;
            }

            const content = parsed.choices?.[0]?.message?.content;
            if (!content) {
              resolve({
                ok: false,
                error: 'No content in OpenAI response'
              });
              return;
            }

            resolve({
              ok: true,
              text: content,
              raw: parsed
            });
          } catch (err) {
            console.error('Failed to parse OpenAI response:', err, data);
            resolve({
              ok: false,
              error: 'Failed to parse OpenAI API response'
            });
          }
        });
      });

      request.on('error', (err) => {
        console.error('OpenAI API request error:', err);
        resolve({
          ok: false,
          error: `OpenAI API request failed: ${err.message}`
        });
      });

      request.write(body);
      request.end();
    });
  }

  /**
   * Check if LLM service is configured and available
   * @returns {boolean}
   */
  isAvailable() {
    return !!this.apiKey;
  }

  /**
   * Get the current model name
   * @returns {string}
   */
  getModel() {
    return this.model;
  }
}

// Export singleton instance
module.exports = new LLMService();
