/**
 * AppointEase AI Service Facade (OpenRouter Migration Layer)
 * 
 * Re-routes AI NLP intent extraction through the centralized OpenRouter Chat Completions Service.
 * Preserves complete backward compatibility for legacy imports, testing hooks, and method signatures.
 */

const openRouterService = require('./openRouterService');

module.exports = {
  ...openRouterService,
  parseSchedulingIntentWithGemini: openRouterService.parseSchedulingIntentWithOpenRouter
};
