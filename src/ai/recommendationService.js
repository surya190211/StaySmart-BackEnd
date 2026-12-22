import { AI_CONFIG } from './aiConfig.js';
import { resolveAiProvider, resolveDeterministicProvider } from './aiProvider.js';
import { validateAiRecommendations } from './responseValidator.js';
import { buildHotelExplanation } from './explanationService.js';

/**
 * Ranks verified hotel offers matching user constraints using LLM or deterministic comparison,
 * enforcing strict hotelId & numeric validation against actual inventory.
 */
export async function rankVerifiedRecommendations(promptText, extracted, verifiedHotels = []) {
  if (!Array.isArray(verifiedHotels) || verifiedHotels.length === 0) {
    return {
      recommendations: [],
      providerUsed: resolveAiProvider().name,
      isFallback: resolveAiProvider().name === 'deterministic-preference-parser',
      rejectedHallucinatedIds: [],
      notice: 'No verified properties returned from authorized providers for these criteria.',
    };
  }

  const ai = resolveAiProvider();
  const limit = Math.min(
    AI_CONFIG.limits.maxRecommendations,
    extracted.compareCount || AI_CONFIG.limits.maxRecommendations
  );

  let rawRanked;
  try {
    rawRanked = await ai.rankAndExplainHotels(promptText, verifiedHotels);
  } catch {
    rawRanked = await resolveDeterministicProvider().rankAndExplainHotels(promptText, verifiedHotels);
  }

  const { validated, rejectedHallucinatedIds, replacedReasoningCount } = validateAiRecommendations(
    rawRanked.recommendations,
    verifiedHotels,
    { extracted }
  );

  // Fill remaining top slots cleanly from verified sorted list if LLM skipped or filtered valid results
  const seenIds = new Set(validated.map((v) => v.hotelId));
  const padded = [...validated];

  for (const h of verifiedHotels) {
    if (padded.length >= limit) break;
    if (!seenIds.has(h.internalHotelId)) {
      const { validated: [safeItem] } = validateAiRecommendations(
        [{ hotelId: h.internalHotelId, reasoning: buildHotelExplanation(h, extracted.intent) }],
        verifiedHotels,
        { extracted }
      );
      if (safeItem) {
        padded.push(safeItem);
        seenIds.add(h.internalHotelId);
      }
    }
  }

  const finalRecommendations = padded.slice(0, limit);

  return {
    recommendations: finalRecommendations,
    providerUsed: rawRanked.providerUsed || ai.name,
    isFallback: Boolean(rawRanked.isFallback),
    rejectedHallucinatedIds,
    replacedReasoningCount,
    notice: rawRanked.notice || 'Ranked strictly from verified provider inventory.',
  };
}
