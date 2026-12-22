import { AI_CONFIG, isLlmConfigured } from './aiConfig.js';
import { getActiveAiProvider, getAiProviderStatus, getFallbackAiProvider } from '../providers/ai/aiProviderFactory.js';

let lastLlmVerification = {
  checkedAt: null,
  status: null,
  errorCode: null,
};

export function recordLlmRuntimeStatus(status, errorCode = null) {
  lastLlmVerification = {
    checkedAt: new Date().toISOString(),
    status,
    errorCode,
  };
}

/**
 * Centralized LLM provider abstraction surfacing distinct LLM vs Inventory operational states.
 */
export function getAiCapabilities() {
  const status = getAiProviderStatus();
  const validProviders = new Set(['none', 'gemini', 'openai']);
  const llmKeyActive = isLlmConfigured();
  let configWarning = null;

  if (!validProviders.has(AI_CONFIG.provider)) {
    configWarning = `Unsupported AI_PROVIDER "${AI_CONFIG.provider}"; deterministic grounded fallback active.`;
  } else if ((AI_CONFIG.provider === 'gemini' || AI_CONFIG.provider === 'openai') && !llmKeyActive) {
    configWarning = `AI_PROVIDER="${AI_CONFIG.provider}" is selected, but its API key is missing or still a placeholder; deterministic fallback is active.`;
  }

  const llmState =
    status.isLiveApi && lastLlmVerification.status === 'llm_auth_failed'
      ? 'llm_unavailable'
      : status.isLiveApi && lastLlmVerification.status === 'llm_unavailable'
        ? 'llm_unavailable'
        : status.isLiveApi
          ? 'live_llm_active'
          : (AI_CONFIG.provider === 'gemini' || AI_CONFIG.provider === 'openai') && !llmKeyActive
            ? 'llm_unavailable'
            : 'deterministic_fallback';

  return {
    ...status,
    llmState,
    model:
      AI_CONFIG.provider === 'gemini'
        ? AI_CONFIG.models.gemini
        : AI_CONFIG.provider === 'openai'
          ? AI_CONFIG.models.openai
          : null,
    configWarning,
    lastVerification: lastLlmVerification,
    config: {
      configuredProvider: AI_CONFIG.provider,
      llmKeyActive,
      strictInventoryValidation: AI_CONFIG.features.requireStrictInventoryValidation,
      multiTurnMemory: AI_CONFIG.features.enableMultiTurnMemory,
      personalizationEnabled: AI_CONFIG.features.enablePersonalization,
    },
  };
}

export async function verifyActiveLlmConnection() {
  const ai = getActiveAiProvider();
  if (typeof ai.verifyConnection !== 'function') {
    recordLlmRuntimeStatus('deterministic_fallback', null);
    return { operational: false, status: 'deterministic_fallback', provider: ai.name };
  }
  const res = await ai.verifyConnection();
  recordLlmRuntimeStatus(res.status, res.errorCode || null);
  return { ...res, provider: ai.name };
}

export function resolveAiProvider() {
  return getActiveAiProvider();
}

export function resolveDeterministicProvider() {
  return getFallbackAiProvider();
}
