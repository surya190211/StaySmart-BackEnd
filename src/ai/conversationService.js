import { AI_CONFIG } from './aiConfig.js';
import { store } from '../db/store.js';

const CONVERSATION_TTL_MS = Number(process.env.AI_CONVERSATION_TTL_MS) || 7 * 24 * 60 * 60 * 1000;

/**
 * Persistent conversation lifecycle backed by Prisma/PostgreSQL (or labeled dev fallback store).
 * Supports per-user isolation, TTL expiration cleanup, message-size caps, and paginated history retrieval.
 */
export async function createOrGetConversation(conversationId, userId = null, options = {}) {
  return store.createOrGetConversation(conversationId, userId, {
    ttlMs: options.ttlMs || CONVERSATION_TTL_MS,
  });
}

export async function appendConversationTurn(
  conv,
  { role, content, extractedRequirements = null, hotelIds = [], statePatch = null },
  options = {}
) {
  let nextState = conv.state || {};
  if (extractedRequirements || statePatch) {
    const cleanExtracted = extractedRequirements
      ? Object.fromEntries(
          Object.entries(extractedRequirements).filter(([, v]) => v !== '' && v !== undefined)
        )
      : {};
    const cleanPatch = statePatch
      ? Object.fromEntries(Object.entries(statePatch).filter(([, v]) => v !== undefined))
      : {};
    nextState = {
      ...nextState,
      ...cleanExtracted,
      ...cleanPatch,
    };
    conv.state = nextState;
  }

  return store.appendConversationMessage(conv.id, {
    role,
    content,
    extractedRequirements,
    hotelIds,
    nextState,
    maxHistoryTurns: AI_CONFIG.limits.maxHistoryTurns,
    ttlMs: options.ttlMs || CONVERSATION_TTL_MS,
  });
}

export async function getConversationSnapshot(conversationId, userId = null, pagination = {}) {
  return store.getConversationSnapshot(conversationId, userId, pagination);
}
