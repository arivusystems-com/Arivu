'use strict';

/**
 * @typedef {Object} LlmMessage
 * @property {'system'|'user'|'assistant'} role
 * @property {string} content
 */

/**
 * @typedef {Object} LlmUsage
 * @property {number} promptTokens
 * @property {number} completionTokens
 * @property {number} totalTokens
 */

/**
 * @typedef {Object} LlmCompletion
 * @property {string} text
 * @property {LlmUsage} usage
 * @property {*} [raw]
 * @property {LlmToolCall[]} [toolCalls]
 */

/**
 * @typedef {Object} LlmCompleteParams
 * @property {LlmMessage[]} messages
 * @property {number} [temperature]
 * @property {number} [maxTokens]
 * @property {string} [modelOverride]
 * @property {Array<{ name: string, description?: string, parameters?: object }>} [tools]
 * @property {string|object} [toolChoice]
 */

/**
 * @typedef {Object} LlmToolCall
 * @property {string} [id]
 * @property {string} name
 * @property {object} arguments
 */

/**
 * Port implemented by modelRouter. Abstracts provider selection, key resolution,
 * and circuit-breaking away from the orchestrator.
 *
 * @typedef {Object} LlmPort
 * @property {(organizationId: string, abilityKey: string, params: LlmCompleteParams) => Promise<LlmCompletion>} complete
 */

module.exports = {};
