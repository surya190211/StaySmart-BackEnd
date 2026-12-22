import axios from 'axios';
import { AIProviderInterface } from './aiProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { AI_CONFIG } from '../../ai/aiConfig.js';

export class GeminiAdapter extends AIProviderInterface {
  constructor() {
    super('gemini');
  }

  get model() {
    return AI_CONFIG.models.gemini || 'gemini-2.0-flash';
  }

  isConfigured() {
    return !isPlaceholderCredential(env.geminiApiKey);
  }

  async postWithRetry(url, body) {
    let attempt = 0;
    const maxRetries = 1;
    while (true) {
      try {
        return await axios.post(url, body, {
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.geminiApiKey,
          },
          timeout: AI_CONFIG.timeouts.llmMs || 12000,
        });
      } catch (err) {
        const status = err.response?.status;
        const isTransient =
          status === 429 ||
          (status >= 500 && status <= 599) ||
          err.code === 'ECONNABORTED' ||
          err.code === 'ETIMEDOUT';
        // Never retry auth/invalid requests (400, 401, 403)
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
        const sanitized = new Error(`Gemini request failed (${code}, status ${status || 'network'}).`);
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
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}`;
      await axios.get(url, {
        headers: { 'x-goog-api-key': env.geminiApiKey },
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

  async generateJson(prompt) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const res = await this.postWithRetry(url, {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1,
        maxOutputTokens: 700,
      },
    });

    const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    try {
      return JSON.parse(rawText);
    } catch {
      const parseErr = new Error('Gemini returned malformed JSON.');
      parseErr.code = 'LLM_INVALID_RESPONSE';
      throw parseErr;
    }
  }

  async parseNaturalLanguageSearch(query) {
    const prompt = `Extract structured hotel search parameters from this traveler query: "${query}".
NEVER invent hotel names or prices. Return ONLY JSON with:
{
  "destination": string,
  "nights": number,
  "maxNightlyBudgetInr": number | null,
  "maxTotalBudgetInr": number | null,
  "amenities": string[],
  "guests": number,
  "rooms": number
}`;

    const parsedParams = await this.generateJson(prompt);
    return {
      parsedParams,
      providerUsed: this.name,
      model: this.model,
      isFallback: false,
      explanation: 'Structured preferences extracted via Gemini.',
    };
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

    const prompt = `You are StaySmart's grounded travel advisor.
Traveler request: "${promptText}"
STRICT RULES:
1. You MUST ONLY select from the verified hotelId values below.
2. NEVER fabricate hotel names, prices, ratings, amenities, distances, or URLs.
3. Explain why each match fits the traveler's request and highlight factual trade-offs using ONLY the supplied JSON numbers.
Verified inventory: ${JSON.stringify(summaryList)}

Return JSON: { "recommendations": [{ "hotelId": string, "reasoning": string }] }`;

    const result = await this.generateJson(prompt);
    const byId = new Map(verifiedHotels.map((h) => [h.internalHotelId, h]));

    const recommendations = (result.recommendations || [])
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
      notice: 'AI explanations generated by Gemini and strictly validated against verified provider hotel IDs.',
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

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const context = {
      destination,
      extractedRequirements: {
        intent: extracted.intent,
        checkIn: extracted.checkIn,
        checkOut: extracted.checkOut,
        adults: extracted.adults,
        children: extracted.children,
        rooms: extracted.rooms,
        maxNightlyBudgetInr: extracted.maxNightlyBudgetInr,
        mealPlan: extracted.mealPlan,
        cancellationPolicy: extracted.cancellationPolicy,
      },
      recentTurns: conversationHistory.slice(-4).map((t) => ({
        role: t.role,
        content: String(t.content || '').slice(0, 260),
      })),
      verifiedHotels: hotels.slice(0, 6).map((h) => ({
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
      verifiedPlaces: nearbyPlaces.slice(0, 6).map((p) => ({
        name: p.name,
        category: p.category,
        distanceMetres: p.distanceMetres,
      })),
    };

    const res = await this.postWithRetry(url, {
      contents: [
        {
          parts: [
            {
              text: `You are StaySmart's grounded travel advisor.
STRICT POLICY:
- Answer helpfully, concisely, and naturally without repeating the user's question verbatim.
- NEVER invent hotels, prices, ratings, amenities, distances, availability counts, cancellation policies, or URLs not in the JSON context.
- If a metric (like guest rating or an amenity) is null/missing, explicitly state it is unavailable from the provider rather than assuming.
Context: ${JSON.stringify(context)}
Question: ${message}`,
            },
          ],
        },
      ],
      generationConfig: { temperature: 0.2, maxOutputTokens: 650 },
    });

    const reply =
      res.data?.candidates?.[0]?.content?.parts?.[0]?.text ||
      'Unable to generate a grounded response right now.';

    return {
      reply,
      referencedHotelIds: hotels.slice(0, 3).map((h) => h.internalHotelId),
      providerUsed: this.name,
      model: this.model,
      isFallback: false,
    };
  }
}
