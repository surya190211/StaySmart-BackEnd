import { store } from '../db/store.js';
import {
  resolveAiProvider,
  resolveDeterministicProvider,
  getAiCapabilities,
  recordLlmRuntimeStatus,
  verifyActiveLlmConnection,
} from './aiProvider.js';
import { parseTravelIntent } from './intentParser.js';
import { getConsentedPersonalization } from './personalizationService.js';
import { buildVerifiedInventoryContext } from './contextBuilder.js';
import { rankVerifiedRecommendations } from './recommendationService.js';
import {
  buildComparisonMatrix,
  buildConversationalSummary,
} from './explanationService.js';
import { validateConversationalReply } from './responseValidator.js';
import {
  appendConversationTurn,
  createOrGetConversation,
  getConversationSnapshot,
} from './conversationService.js';
import { getDestinationContext } from './destinationService.js';

/**
 * Central AI orchestration layer connecting natural-language intent,
 * consented personalization, real provider inventory, comparison scoring,
 * strict validation, and multi-turn conversation state.
 */
export const aiService = {
  getCapabilities() {
    return getAiCapabilities();
  },

  async verifyCapabilities() {
    await verifyActiveLlmConnection();
    return getAiCapabilities();
  },

  async extractRequirements(query, { priorState = {}, overrides = {} } = {}) {
    const det = parseTravelIntent(query, priorState);
    const ai = resolveAiProvider();
    let providerUsed = det.destination ? 'deterministic-preference-parser' : ai.name;
    let isFallback = ai.name === 'deterministic-preference-parser';
    let llmParams = null;

    if (ai.name !== 'deterministic-preference-parser') {
      try {
        const res = await ai.parseNaturalLanguageSearch(query);
        llmParams = res.parsedParams || null;
        providerUsed = res.providerUsed || ai.name;
        isFallback = false;
        recordLlmRuntimeStatus('live_llm_active');
      } catch (err) {
        isFallback = true;
        providerUsed = resolveDeterministicProvider().name;
        recordLlmRuntimeStatus(
          err?.code === 'LLM_AUTH_FAILED' ? 'llm_auth_failed' : 'llm_unavailable',
          err?.code || err?.message || 'LLM_CALL_FAILED'
        );
      }
    }

    // Merge LLM insights carefully with deterministic extractor (keeping strict type & date safety)
    const merged = {
      ...det,
      ...(llmParams?.destination && !det.destination ? { destination: llmParams.destination } : {}),
      ...(llmParams?.maxNightlyBudgetInr && !det.maxNightlyBudgetInr
        ? { maxNightlyBudgetInr: Number(llmParams.maxNightlyBudgetInr) }
        : {}),
      ...(llmParams?.guests && det.adults === 2 ? { adults: Number(llmParams.guests), guests: Number(llmParams.guests) } : {}),
      ...(llmParams?.rooms && det.rooms === 1 ? { rooms: Number(llmParams.rooms) } : {}),
      ...(overrides.destination ? { destination: overrides.destination } : {}),
      ...(overrides.checkIn ? { checkIn: overrides.checkIn } : {}),
      ...(overrides.checkOut ? { checkOut: overrides.checkOut } : {}),
      ...(overrides.guests ? { guests: overrides.guests, adults: overrides.guests } : {}),
      ...(overrides.rooms ? { rooms: overrides.rooms } : {}),
      ...(overrides.maxBudgetInr ? { maxNightlyBudgetInr: overrides.maxBudgetInr } : {}),
      ...(Array.isArray(overrides.amenities) && overrides.amenities.length > 0
        ? { amenities: overrides.amenities, preferredFacilities: overrides.amenities }
        : {}),
    };

    return {
      extractedRequirements: merged,
      providerUsed,
      isFallback,
    };
  },

  async naturalLanguageSearch({ query, checkIn, checkOut, user = null, customAdapters = null }) {
    const personalization = await getConsentedPersonalization(user);
    const priorState = {};
    if (personalization.consented && personalization.profileSummary?.defaultStayType) {
      priorState.stayType = personalization.profileSummary.defaultStayType;
    }

    const { extractedRequirements, providerUsed, isFallback } = await this.extractRequirements(query, {
      priorState,
      overrides: { checkIn, checkOut },
    });

    const ctx = await buildVerifiedInventoryContext(extractedRequirements, { customAdapters });

    await store
      .recordAiRecommendation({
        userId: user?.id || null,
        recommendationType: 'search',
        destination: extractedRequirements.destination || 'Unspecified',
        queryPrompt: query,
        recommendationData: {
          parsedParams: extractedRequirements,
          verifiedHotelIds: ctx.hotels.map((h) => h.internalHotelId),
        },
        providerUsed,
        isFallback,
      })
      .catch(() => {});

    return {
      query,
      parsedParams: extractedRequirements,
      extractedRequirements,
      personalizationApplied: personalization.consented,
      providerUsed,
      isFallback,
      explanation: `Extracted requirements${
        extractedRequirements.destination ? ` for ${extractedRequirements.destination}` : ''
      } and queried authorized hotel providers.`,
      hotels: ctx.hotels,
      comparisonMatrix: buildComparisonMatrix(ctx.hotels, extractedRequirements.compareCount || 3),
      providerError: ctx.providerError,
    };
  },

  async recommendHotels(params, { user = null, customAdapters = null } = {}) {
    const personalization = await getConsentedPersonalization(user);
    let targetDestination = params.destination || '';
    let maxBudgetInr = params.maxBudgetInr;

    if (personalization.consented && personalization.profileSummary) {
      if (!targetDestination && personalization.profileSummary.recentDestinations[0]) {
        targetDestination = personalization.profileSummary.recentDestinations[0];
      } else if (!targetDestination && personalization.profileSummary.preferredDestinations[0]) {
        targetDestination = personalization.profileSummary.preferredDestinations[0];
      }
      if (!maxBudgetInr && personalization.profileSummary.budgetMaxInr) {
        maxBudgetInr = personalization.profileSummary.budgetMaxInr;
      }
    }

    let promptText = params.prompt || '';
    if (!promptText) {
      promptText = `Verified accommodations${targetDestination ? ` in ${targetDestination}` : ''}${
        maxBudgetInr ? ` under ₹${maxBudgetInr}/night` : ''
      }.`;
    }

    const { extractedRequirements, isFallback } = await this.extractRequirements(promptText, {
      overrides: {
        destination: targetDestination || undefined,
        checkIn: params.checkIn,
        checkOut: params.checkOut,
        guests: params.guests,
        rooms: params.rooms,
        maxBudgetInr,
        amenities: params.amenities,
      },
    });

    if (!extractedRequirements.destination) {
      extractedRequirements.destination = 'Jaipur, Rajasthan, India';
    }

    const ctx = await buildVerifiedInventoryContext(extractedRequirements, { customAdapters });

    if (ctx.hotels.length === 0) {
      return {
        prompt: promptText,
        destination: extractedRequirements.destination,
        extractedRequirements,
        personalizationApplied: personalization.consented,
        providerUsed: resolveAiProvider().name,
        isFallback,
        recommendations: [],
        comparisonMatrix: [],
        providerError: ctx.providerError,
        notice:
          ctx.providerError?.message ||
          'No verified hotels matched your criteria from authorized hotel providers.',
      };
    }

    const ranked = await rankVerifiedRecommendations(promptText, extractedRequirements, ctx.hotels);

    await store
      .recordAiRecommendation({
        userId: user?.id || null,
        recommendationType: 'hotel',
        destination: extractedRequirements.destination,
        queryPrompt: promptText,
        recommendationData: ranked.recommendations,
        providerUsed: ranked.providerUsed,
        isFallback: ranked.isFallback,
      })
      .catch(() => {});

    return {
      prompt: promptText,
      destination: extractedRequirements.destination,
      extractedRequirements,
      personalizationApplied: personalization.consented,
      providerUsed: ranked.providerUsed,
      isFallback: ranked.isFallback,
      notice: ranked.notice,
      recommendations: ranked.recommendations,
      comparisonMatrix: buildComparisonMatrix(ctx.hotels, extractedRequirements.compareCount || 3),
      providerError: ctx.providerError,
    };
  },

  async chatAssistant(
    { message, conversationId = null, destination = '', hotelId = '', checkIn, checkOut },
    { user = null, customAdapters = null } = {}
  ) {
    const startedAt = Date.now();
    const conv = await createOrGetConversation(conversationId, user?.id || null);
    const personalization = await getConsentedPersonalization(user);

    const priorState = {
      ...(conv.state || {}),
      ...(destination ? { destination } : {}),
      ...(hotelId ? { focusedHotelId: hotelId } : {}),
    };

    const { extractedRequirements, isFallback } = await this.extractRequirements(message, {
      priorState,
      overrides: {
        ...(checkIn ? { checkIn } : {}),
        ...(checkOut ? { checkOut } : {}),
      },
    });

    await appendConversationTurn(conv, {
      role: 'user',
      content: message,
      extractedRequirements,
    });

    const ctx = await buildVerifiedInventoryContext(extractedRequirements, { customAdapters });

    // For property-specific follow-up Q&A ("does this hotel have free cancellation", "difference between these two hotels"),
    // prefer the previously inspected/selected hotels if present in the retrieved verified inventory.
    let workingHotels = ctx.hotels;
    const isFollowUpOnSelected =
      ['policy_question', 'amenity_question'].includes(extractedRequirements.intent) ||
      (extractedRequirements.intent === 'compare' &&
        /\b(?:these\s+(?:two|hotels)|those\s+(?:two|hotels)|both)\b/i.test(message));

    if (isFollowUpOnSelected && Array.isArray(priorState.selectedHotelIds) && priorState.selectedHotelIds.length > 0) {
      const selectedSet = new Set(priorState.selectedHotelIds);
      const matched = ctx.hotels.filter((h) => selectedSet.has(h.internalHotelId));
      if (matched.length > 0) {
        workingHotels = matched;
      }
    } else if (hotelId) {
      const matchedByProp = ctx.hotels.filter((h) => h.internalHotelId === hotelId);
      if (matchedByProp.length > 0) {
        workingHotels = matchedByProp;
      }
    }

    const ranked = await rankVerifiedRecommendations(message, extractedRequirements, workingHotels);
    const comparisonMatrix = buildComparisonMatrix(
      workingHotels,
      extractedRequirements.compareCount || 3
    );

    // Optionally ask active LLM to craft conversational prose, STRICTLY validated against verified inventory
    const deterministicSummary = buildConversationalSummary({
      extracted: extractedRequirements,
      hotels: workingHotels,
      recommendations: ranked.recommendations,
      comparisonMatrix,
      nearbyPlaces: ctx.nearbyPlaces,
      providerError: ctx.providerError,
    });
    let reply = deterministicSummary;
    let conversationalValidation = {
      passed: true,
      replacedWithDeterministicSummary: false,
      reason: null,
    };
    let effectiveFallback = isFallback;
    let llmError = null;
    let activeProviderName = ranked.providerUsed;

    const ai = resolveAiProvider();
    if (ai.name !== 'deterministic-preference-parser' && (workingHotels.length > 0 || ctx.nearbyPlaces.length > 0)) {
      try {
        const recentTurns = Array.isArray(conv.messages) ? conv.messages.slice(-6) : [];
        const llmAns = await ai.answerTravelQuestion({
          message,
          destination: extractedRequirements.destination || 'India',
          extracted: extractedRequirements,
          recentTurns,
          hotels: workingHotels,
          nearbyPlaces: ctx.nearbyPlaces,
        });
        if (llmAns?.reply) {
          recordLlmRuntimeStatus('live_llm_active');
          const check = validateConversationalReply(llmAns.reply, {
            verifiedHotels: workingHotels,
            verifiedPlaces: ctx.nearbyPlaces,
            extracted: extractedRequirements,
            fallbackSummary: deterministicSummary,
          });
          reply = check.reply;
          conversationalValidation = check.validation;
          if (!check.validation.passed) {
            effectiveFallback = true;
          } else {
            activeProviderName = llmAns.providerUsed || ai.name;
            effectiveFallback = false;
          }
        }
      } catch (err) {
        reply = deterministicSummary;
        effectiveFallback = true;
        llmError = {
          code: err?.code || 'LLM_UNAVAILABLE',
          message: err?.message || 'LLM request failed; using deterministic verified summary.',
        };
        recordLlmRuntimeStatus(
          err?.code === 'LLM_AUTH_FAILED' ? 'llm_auth_failed' : 'llm_unavailable',
          err?.code || err?.message || 'LLM_CALL_FAILED'
        );
      }
    }

    const referencedIds = ranked.recommendations.map((r) => r.hotelId);
    await appendConversationTurn(conv, {
      role: 'assistant',
      content: reply,
      hotelIds: referencedIds,
      statePatch:
        referencedIds.length > 0
          ? { selectedHotelIds: referencedIds.slice(0, extractedRequirements.compareCount || 3) }
          : null,
    });

    const caps = getAiCapabilities();

    return {
      conversationId: conv.id,
      reply,
      intent: extractedRequirements.intent,
      extractedRequirements,
      personalizationApplied: personalization.consented,
      recommendations: ranked.recommendations,
      comparisonMatrix,
      hotels: workingHotels.slice(0, 6),
      nearbyPlaces: ctx.nearbyPlaces.slice(0, 6),
      referencedHotelIds: referencedIds,
      providerUsed: conversationalValidation.replacedWithDeterministicSummary
        ? resolveDeterministicProvider().name
        : activeProviderName,
      isFallback: effectiveFallback,
      llmState: caps.llmState,
      llmError,
      latencyMs: Date.now() - startedAt,
      conversationalValidation,
      providerError: ctx.providerError,
      hotelIdContext: hotelId || null,
    };
  },

  async getConversation(conversationId, userId = null, pagination = {}) {
    return getConversationSnapshot(conversationId, userId, pagination);
  },

  async getDestinationSummary(destination, opts) {
    return getDestinationContext(destination, opts);
  },
};
