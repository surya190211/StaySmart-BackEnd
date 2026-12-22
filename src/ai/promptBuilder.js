import { AI_CONFIG } from './aiConfig.js';

/**
 * Builds structured, injection-resistant prompts containing ONLY verified inventory summaries.
 */
export function buildStructuredExtractionPrompt(userQuery) {
  return `Extract structured hotel search parameters from this traveler request: "${String(userQuery).slice(0, AI_CONFIG.limits.maxQueryLength)}".
NEVER invent hotel names, prices, or booking links. Return ONLY valid JSON with:
{
  "destination": string,
  "landmark": string,
  "nights": number | null,
  "adults": number | null,
  "children": number | null,
  "rooms": number | null,
  "maxNightlyBudgetInr": number | null,
  "maxTotalBudgetInr": number | null,
  "propertyType": "hotel" | "hostel" | "resort" | "apartment" | "guesthouse" | null,
  "mealPlan": "RO" | "BB" | "HB" | "FB" | "AI" | "all",
  "cancellationPolicy": "free_cancellation" | "all",
  "minGuestRating": number,
  "minStarRating": number,
  "amenities": string[],
  "intent": string
}`;
}

export function buildGroundedRankingPrompt(userRequest, verifiedHotels = [], userPreferences = null) {
  const safeInventory = verifiedHotels.slice(0, AI_CONFIG.limits.maxContextHotels).map((h) => ({
    hotelId: h.internalHotelId,
    providerId: h.providerId,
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
    staySmartScore: h.staySmartScore?.summaryLabel,
    redirectEligible: (h.offers || []).some((o) => o.redirectEligible),
    amenities: (h.amenities || []).slice(0, 8),
  }));

  return {
    system: `You are StaySmart's grounded hotel comparison advisor.
STRICT POLICIES:
1. You MUST ONLY reference hotelId values from the provided Verified Inventory JSON.
2. NEVER fabricate hotel names, prices, ratings, facilities, availability, or external booking URLs.
3. Explain advantages and trade-offs accurately using ONLY supplied metrics (including missing rating/link notices when absent).`,
    user: JSON.stringify({
      request: String(userRequest).slice(0, AI_CONFIG.limits.maxQueryLength),
      consentedPreferences: userPreferences || null,
      verifiedInventory: safeInventory,
    }),
  };
}
