import { env } from '../../config/env.js';
import { GeminiAdapter } from './geminiAdapter.js';
import { OpenAIAdapter } from './openaiAdapter.js';
import { FallbackAiProvider } from './fallbackAiProvider.js';

const gemini = new GeminiAdapter();
const openai = new OpenAIAdapter();
const fallback = new FallbackAiProvider();

export function getAiProviderStatus() {
  if (env.aiProvider === 'gemini' && gemini.isConfigured()) {
    return { activeProvider: 'gemini', isLiveApi: true, isFallback: false };
  }
  if (env.aiProvider === 'openai' && openai.isConfigured()) {
    return { activeProvider: 'openai', isLiveApi: true, isFallback: false };
  }
  return {
    activeProvider: fallback.name,
    isLiveApi: false,
    isFallback: true,
    note: 'No LLM key configured; deterministic preference extraction & grounded scoring active.',
  };
}

export function getActiveAiProvider() {
  if (env.aiProvider === 'gemini' && gemini.isConfigured()) return gemini;
  if (env.aiProvider === 'openai' && openai.isConfigured()) return openai;
  return fallback;
}

export function getFallbackAiProvider() {
  return fallback;
}
