import axios from 'axios';
import { AIProviderInterface } from './aiProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { AI_CONFIG } from '../../ai/aiConfig.js';

export class OpenAIAdapter extends AIProviderInterface {
  constructor() {
    super('openai');
  }

  get model() {
    return AI_CONFIG.models.openai || 'gpt-4o-mini';
  }

  isConfigured() {
    return !isPlaceholderCredential(env.openaiApiKey);
  }

  async chatCompletion({ system, user, jsonMode = false, maxTokens = 650 }) {
    let attempt = 0;
    const maxRetries = 1;
    while (true) {
      try {
        const res = await axios.post(
          'https://api.openai.com/v1/chat/completions',
          {
            model: this.model,
            temperature: jsonMode ? 0.1 : 0.2,
            max_tokens: maxTokens,
            ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          },
          {
            headers: {
              Authorization: `Bearer ${env.openaiApiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: AI_CONFIG.timeouts.llmMs || 12000,
          }
        );
        return res.data?.choices?.[0]?.message?.content || '';
      } catch (err) {
        const status = err.response?.status;
        const isTransient =
          status === 429 ||
          (status >= 500 && status <= 599) ||
          err.code === 'ECONNABORTED' ||
          err.code === 'ETIMEDOUT';
        if (isTransient && attempt < maxRetries) {
          attempt += 1;
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        const code =
          status === 401 || status === 403
            ? 'LLM_AUTH_FAILED'
            : status === 429
              ? 'LLM_RATE_LIMITED'
              : status === 400
                ? 'LLM_INVALID_REQUEST'
                : err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT'
                  ? 'LLM_TIMEOUT'
                  : 'LLM_UNAVAILABLE';
        const sanitized = new Error(`OpenAI request failed (${code}, status ${status || 'network'}).`);
        sanitized.statusCode = status === 429 ? 429 : status && status >= 400 && status < 500 ? 400 : 502;
        sanitized.code = code;
        throw sanitized;
      }
    }
  }

  async verifyConnection() {
    if (!this.isConfigured()) {
      return { operational: false, status: 'not_configured', model: this.model };
    }
    try {
      await axios.get(`https://api.openai.com/v1/models/${this.model}`, {
        headers: { Authorization: `Bearer ${env.openaiApiKey}` },
        timeout: 6000,
      });
      return { operational: true, status: 'live_llm_active', model: this.model };
    } catch (err) {
      const status = err.response?.status;
      return {
        operational: false,
        status: status === 401 || status === 403 ? 'llm_auth_failed' : 'llm_unavailable',
        model: this.model,
        errorCode: status === 401 || status === 403 ? 'LLM_AUTH_FAILED' : 'LLM_UNAVAILABLE',
      };
    }
  }

  async parseNaturalLanguageSearch(query) {
    const raw = await this.chatCompletion({
      jsonMode: true,
      maxTokens: 450,
      system:
        'Extract structured hotel search parameters as JSON: destination, nights, maxNightlyBudgetInr, maxTotalBudgetInr, amenities, guests, rooms. Never invent hotels.',
      user: query,
    });
    try {
      return {
        parsedParams: JSON.parse(raw || '{}'),
        providerUsed: this.name,
        model: this.model,
        isFallback: false,
        explanation: 'Structured preferences extracted via OpenAI.',
      };
    } catch {
      const parseErr = new Error('OpenAI returned malformed JSON.');
      parseErr.code = 'LLM_INVALID_RESPONSE';
      throw parseErr;
    }
  }

  async rankAndExplainHotels(promptText, verifiedHotels = []) {
    if (verifiedHotels.length === 0) {
      return { recommendations: [], providerUsed: this.name, model: this.model, isFallback: false };
    }

    const summaryList = verifiedHotels.map((h) => ({
      hotelId: h.internalHotelId,
      hotelName: h.hotelName,
      propertyTypeLabel: h.propertyTypeLabel,
      city: h.city,
      lowestTotalInr: h.lowestTotalInr,
      lowestNightlyInr: h.lowestNightlyInr,
      lowestOriginalPrice: h.lowestOriginalPrice,
      lowestOriginalCurrency: h.lowestOriginalCurrency,
      distanceFromCenterKm: h.distanceFromCenterKm,
      hasFreeCancellation: h.hasFreeCancellation,
      boardOptionsAvailable: h.boardOptionsAvailable,
      starRating: h.starRating,
      guestRating: h.guestRating,
      amenities: h.amenities,
      staySmartScore: h.staySmartScore?.summaryLabel || null,
    }));

    const raw = await this.chatCompletion({
      jsonMode: true,
      maxTokens: 700,
      system:
        'ONLY rank verified hotelIds provided in input. Never invent hotels, prices, ratings, amenities, distances, or URLs. Return JSON { "recommendations": [{ "hotelId": string, "reasoning": string }] }.',
      user: `Request: ${promptText}\nVerified inventory: ${JSON.stringify(summaryList)}`,
    });

    let parsed;
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      const parseErr = new Error('OpenAI returned malformed JSON.');
      parseErr.code = 'LLM_INVALID_RESPONSE';
      throw parseErr;
    }
    const byId = new Map(verifiedHotels.map((h) => [h.internalHotelId, h]));

    const recommendations = (parsed.recommendations || [])
      .filter((r) => r && byId.has(r.hotelId))
      .slice(0, 5)
      .map((r) => {
        const h = byId.get(r.hotelId);
        return {
          hotelId: h.internalHotelId,
          providerId: h.providerId,
          providerHotelId: h.providerHotelId,
          hotelName: h.hotelName,
          city: h.city,
          country: h.country,
          lowestTotalInr: h.lowestTotalInr ?? null,
          rating: h.rating ?? null,
          ratingSource: h.ratingSource || null,
          reasoning: r.reasoning,
        };
      });

    return {
      recommendations,
      providerUsed: this.name,
      model: this.model,
      isFallback: false,
      notice: 'AI explanations generated by OpenAI and strictly validated against verified provider hotel IDs.',
    };
  }

  async answerTravelQuestion({
    message,
    destination,
    hotels = [],
    nearbyPlaces = [],
    extracted = {},
    conversationHistory = [],
  }) {
    if (hotels.length === 0 && nearbyPlaces.length === 0) {
      return {
        reply:
          'No verified hotels or Google Places data are currently available for this query. StaySmart cannot generate unverified hotel names, prices, or nearby locations.',
        referencedHotelIds: [],
        providerUsed: this.name,
        model: this.model,
        isFallback: false,
      };
    }

    const reply = await this.chatCompletion({
      maxTokens: 650,
      system:
        'You are StaySmart travel advisor. Be concise, natural, and helpful. Never invent hotel names, prices, ratings, amenities, distances, availability counts, cancellation rules, URLs, or places not present in the provided verified JSON context.',
      user: `Destination: ${destination}\nVerified context: ${JSON.stringify({
        extractedRequirements: {
          intent: extracted.intent,
          checkIn: extracted.checkIn,
          checkOut: extracted.checkOut,
          adults: extracted.adults,
          children: extracted.children,
          rooms: extracted.rooms,
          maxNightlyBudgetInr: extracted.maxNightlyBudgetInr,
        },
        recentTurns: conversationHistory.slice(-4).map((t) => ({
          role: t.role,
          content: String(t.content || '').slice(0, 260),
        })),
        hotels: hotels.slice(0, 6).map((h) => ({
          hotelId: h.internalHotelId,
          name: h.hotelName,
          propertyType: h.propertyTypeLabel,
          lowestTotalInr: h.lowestTotalInr,
          lowestNightlyInr: h.lowestNightlyInr,
          lowestOriginalPrice: h.lowestOriginalPrice,
          lowestOriginalCurrency: h.lowestOriginalCurrency,
          starRating: h.starRating,
          guestRating: h.guestRating,
          distanceFromCenterKm: h.distanceFromCenterKm,
          amenities: (h.amenities || []).slice(0, 10),
          boardOptionsAvailable: h.boardOptionsAvailable,
          provider: h.providerId,
          hasFreeCancellation: Boolean(h.hasFreeCancellation),
          redirectEligible: (h.offers || []).some((o) => o.redirectEligible && o.outboundUrl),
        })),
        nearbyPlaces: nearbyPlaces.slice(0, 6).map((p) => ({
          name: p.name,
          category: p.category,
          distanceMetres: p.distanceMetres,
        })),
      })}\nQuestion: ${message}`,
    });

    return {
      reply,
      referencedHotelIds: hotels.slice(0, 3).map((h) => h.internalHotelId),
      providerUsed: this.name,
      model: this.model,
      isFallback: false,
    };
  }
}
