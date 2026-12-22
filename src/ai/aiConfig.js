import { env, isPlaceholderCredential } from '../config/env.js';

export const AI_CONFIG = {
  get provider() {
    return env.aiProvider || 'none'; // 'gemini' | 'openai' | 'none'
  },
  models: {
    gemini: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    openai: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  },
  timeouts: {
    llmMs: 12000,
  },
  limits: {
    maxHistoryTurns: 12,
    maxRecommendations: 5,
    maxCompareProperties: 4,
    maxContextHotels: 12,
    maxQueryLength: 600,
  },
  features: {
    enablePersonalization: process.env.AI_PERSONALIZATION_ENABLED !== 'false',
    enableMultiTurnMemory: true,
    requireStrictInventoryValidation: true,
  },
};

export function isLlmConfigured(provider = AI_CONFIG.provider) {
  if (provider === 'gemini') return !isPlaceholderCredential(env.geminiApiKey);
  if (provider === 'openai') return !isPlaceholderCredential(env.openaiApiKey);
  return false;
}
