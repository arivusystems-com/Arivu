const { AiProviderError } = require('../errors');

const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

function splitMessages(messages) {
  const system = (messages || [])
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || ''))
    .join('\n\n');
  const conversation = (messages || [])
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: String(message.content || ''),
    }));
  return { system, conversation };
}

function createAnthropicLlmAdapter() {
  return {
    provider: 'anthropic',

    async complete({ apiKey, model, messages, temperature = 0.2, maxTokens = 800, tools }) {
      if (!apiKey) {
        throw new AiProviderError('Anthropic API key is not configured', 'ANTHROPIC_KEY_MISSING', 400);
      }

      const { system, conversation } = splitMessages(messages);
      const send = (includeTemperature) => fetch(ANTHROPIC_MESSAGES_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          system: system || undefined,
          messages: conversation,
          ...(includeTemperature ? { temperature } : {}),
          max_tokens: maxTokens,
          ...(Array.isArray(tools) && tools.length
            ? {
              tools: tools.map((tool) => ({
                name: tool.name,
                description: tool.description || '',
                input_schema: tool.parameters || { type: 'object', properties: {} },
              })),
            }
            : {}),
        }),
      });

      let response = await send(true);
      let payload = await response.json().catch(() => ({}));
      // Newer models reject sampling params; retry without temperature.
      if (!response.ok && /temperature/i.test(String(payload?.error?.message || ''))) {
        response = await send(false);
        payload = await response.json().catch(() => ({}));
      }
      if (!response.ok) {
        const message = payload?.error?.message || `Anthropic request failed with status ${response.status}`;
        throw new AiProviderError(message, payload?.error?.type || 'ANTHROPIC_REQUEST_FAILED', response.status);
      }

      const text = (payload?.content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text || '')
        .join('');
      const toolCalls = (payload?.content || [])
        .filter((block) => block.type === 'tool_use')
        .map((block) => ({ id: block.id, name: block.name, arguments: block.input || {} }));

      const promptTokens = payload?.usage?.input_tokens || 0;
      const completionTokens = payload?.usage?.output_tokens || 0;

      return {
        text,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
        toolCalls,
        raw: payload,
      };
    },

    // Non-streaming fallback: yields the full completion once.
    async *stream(options) {
      const result = await this.complete(options);
      if (result.text) {
        yield { type: 'delta', text: result.text };
      }
      yield { type: 'done', usage: result.usage };
    },
  };
}

module.exports = {
  createAnthropicLlmAdapter,
};
