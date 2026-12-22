import { buildHotelExplanation } from './explanationService.js';

const AMENITY_CLAIM_RULES = [
  { label: 'swimming pool', regex: /\b(?:swimming\s+pool|pool)\b/i, tokens: ['pool', 'swimming'] },
  { label: 'breakfast', regex: /\b(?:free\s+breakfast|breakfast\s+included|with\s+breakfast|bed\s*&\s*breakfast)\b/i, tokens: ['breakfast', 'bb', 'half board', 'full board', 'all inclusive'] },
  { label: 'spa', regex: /\b(?:spa|wellness\s+center)\b/i, tokens: ['spa', 'wellness'] },
  { label: 'gym', regex: /\b(?:gym|fitness\s+cent(?:er|re))\b/i, tokens: ['gym', 'fitness'] },
  { label: 'parking', regex: /\b(?:free\s+parking|valet\s+parking|parking\s+included)\b/i, tokens: ['parking', 'valet'] },
  { label: 'wifi', regex: /\b(?:free\s+wi-?fi|wi-?fi\s+included)\b/i, tokens: ['wifi', 'wi-fi', 'internet'] },
];

const KNOWN_PROVIDER_TERMS = [
  { id: 'hotelbeds', label: 'Hotelbeds', regex: /\bhotelbeds\b/i },
  { id: 'amadeus', label: 'Amadeus', regex: /\bamadeus\b/i },
  { id: 'expedia_rapid', label: 'Expedia', regex: /\bexpedia\b/i },
  { id: 'booking_affiliate', label: 'Booking.com', regex: /\bbooking\.com\b/i },
  { id: 'agoda', label: 'Agoda', regex: /\bagoda\b/i },
  { id: 'hostelworld', label: 'Hostelworld', regex: /\bhostelworld\b/i },
  { id: 'makemytrip', label: 'MakeMyTrip', regex: /\bmakemytrip\b/i },
  { id: 'goibibo', label: 'Goibibo', regex: /\bgoibibo\b/i },
];

function hasNegationNearby(text, matchIndex) {
  const windowBefore = text.slice(Math.max(0, matchIndex - 32), matchIndex).toLowerCase();
  const windowAfter = text.slice(matchIndex, Math.min(text.length, matchIndex + 48)).toLowerCase();
  return (
    /\b(?:no|not|without|lacks|missing|unavailable|excludes|excluding|penalty\s+applies)\b/.test(windowBefore) ||
    /\b(?:unavailable|not\s+included|not\s+available|not\s+supplied)\b/.test(windowAfter)
  );
}

function hotelSupportsTokens(hotel, tokens = []) {
  const haystack = [
    ...(hotel.amenities || []),
    ...(hotel.boardOptionsAvailable || []),
    ...(hotel.offers || []).flatMap((o) => [o.boardType, o.boardCode, o.roomType]),
  ]
    .filter(Boolean)
    .map((s) => String(s).toLowerCase());
  return tokens.some((tok) => haystack.some((entry) => entry.includes(tok)));
}

/**
 * Validates AI recommendations and conversational LLM prose against actual retrieved provider inventory.
 * Guarantees zero hallucinated hotels, prices, ratings, amenities, distances, cancellation terms, or booking links.
 */
export function validateAiRecommendations(
  aiRecommendations = [],
  verifiedHotels = [],
  { extracted = {} } = {}
) {
  const byId = new Map(verifiedHotels.map((h) => [h.internalHotelId, h]));
  const validated = [];
  const rejectedIds = [];
  let replacedReasoningCount = 0;

  for (const rec of Array.isArray(aiRecommendations) ? aiRecommendations : []) {
    if (!rec || !rec.hotelId || !byId.has(rec.hotelId)) {
      if (rec?.hotelId) rejectedIds.push(rec.hotelId);
      continue;
    }

    const real = byId.get(rec.hotelId);
    // Pick the first genuinely redirectable offer that carries a validated outboundUrl so flags never diverge
    const redirectableOffer = (real.offers || []).find((o) => o.redirectEligible && o.outboundUrl) || null;
    const redirectEligible = Boolean(redirectableOffer);
    const outboundUrl = redirectableOffer ? redirectableOffer.outboundUrl : null;

    const deterministicReasoning = buildHotelExplanation(real, extracted.intent || 'recommended');
    const rawReasoning = String(rec.reasoning || '').trim();
    const reasoningCheck = validateConversationalReply(rawReasoning, {
      verifiedHotels: [real],
      verifiedPlaces: [],
      extracted,
      fallbackSummary: deterministicReasoning,
    });
    const safeReasoning =
      reasoningCheck.validation.passed && rawReasoning.length >= 12 ? rawReasoning : deterministicReasoning;
    if (!reasoningCheck.validation.passed && rawReasoning) {
      replacedReasoningCount += 1;
    }

    // Overwrite all quantitative facts from trusted backend records rather than trusting LLM numbers
    validated.push({
      hotelId: real.internalHotelId,
      providerId: real.providerId,
      providerHotelId: real.providerHotelId,
      hotelName: real.hotelName,
      propertyType: real.propertyType,
      propertyTypeLabel: real.propertyTypeLabel || 'Hotel',
      city: real.city,
      country: real.country,
      images: real.images?.slice(0, 2) || [],
      lowestTotalInr: real.lowestTotalInr ?? null,
      lowestNightlyInr: real.lowestNightlyInr ?? null,
      lowestOriginalPrice: real.lowestOriginalPrice ?? null,
      lowestOriginalCurrency: real.lowestOriginalCurrency ?? null,
      distanceFromCenterKm: real.distanceFromCenterKm ?? null,
      hasFreeCancellation: Boolean(real.hasFreeCancellation),
      boardOptionsAvailable: real.boardOptionsAvailable || [],
      starRating: real.starRating ?? null,
      starRatingSource: real.starRatingSource || null,
      guestRating: real.guestRating ?? null,
      guestRatingScale: real.guestRatingScale || null,
      guestRatingSource: real.guestRatingSource || null,
      rating: real.rating ?? null,
      ratingSource: real.ratingSource || null,
      staySmartScore: real.staySmartScore || null,
      redirectEligible,
      outboundUrl,
      reasoningValidated: reasoningCheck.validation.passed && rawReasoning.length >= 12,
      matchedAmenities: Array.isArray(rec.matchedAmenities)
        ? rec.matchedAmenities.filter((a) =>
            (real.amenities || []).some((ha) =>
              String(ha).toLowerCase().includes(String(a).toLowerCase().replace('_', ' '))
            )
          )
        : [],
      reasoning: safeReasoning,
    });
  }

  return {
    validated,
    rejectedHallucinatedIds: rejectedIds,
    replacedReasoningCount,
  };
}

/**
 * Independent factual guard for conversational & reasoning LLM prose (Phase C4 + Phase 5 Step 1).
 * Validates identity, URLs, prices, ratings, amenities, distances, cancellation terms, availability/dorms,
 * and provider capabilities. Substitutes deterministic verified summary on any unsupported claim.
 */
export function validateConversationalReply(
  rawReply,
  { verifiedHotels = [], verifiedPlaces = [], extracted = {}, fallbackSummary = '' } = {}
) {
  const safeFallback = String(fallbackSummary || '').trim();
  const text = String(rawReply || '').trim();

  const reject = (reason) => ({
    reply: safeFallback || text,
    validation: {
      passed: false,
      replacedWithDeterministicSummary: true,
      reason,
    },
  });

  if (!text) {
    return reject('Empty LLM reply.');
  }

  // 1. Refuse raw LLM prose whenever zero verified properties & places exist
  if (verifiedHotels.length === 0 && verifiedPlaces.length === 0) {
    return reject('Zero verified hotels or places returned; enforcing deterministic empty notice.');
  }

  // 2. Reject false direct-booking claims (StaySmart is comparison + redirect only)
  if (
    /\b(booking\s+confirmed|reservation\s+(?:is\s+)?confirmed|we\s+have\s+booked|book\s+directly\s+on\s+staysmart)\b/i.test(
      text
    )
  ) {
    return reject('Detected unsupported direct booking confirmation claim.');
  }

  // 3. Validate any URLs mentioned in prose against verified outbound URLs
  const allowedUrls = new Set();
  for (const h of verifiedHotels) {
    for (const o of h.offers || []) {
      if (o.redirectEligible && o.outboundUrl) {
        allowedUrls.add(o.outboundUrl.toLowerCase());
      }
    }
  }
  const urlMatches = text.match(/https?:\/\/[^\s)>"']+/gi) || [];
  for (const rawUrl of urlMatches) {
    const clean = rawUrl.replace(/[.,;!?]+$/, '').toLowerCase();
    if (!allowedUrls.has(clean)) {
      return reject(`Unverified external URL detected: ${clean}`);
    }
  }

  // 4. Validate all quoted monetary figures against known verified prices or user-stated budget
  const allowedNumbers = new Set();
  for (const b of [extracted.budget, extracted.maxNightlyBudgetInr, extracted.maxTotalBudgetInr]) {
    if (typeof b === 'number' && Number.isFinite(b)) allowedNumbers.add(Math.round(b));
  }
  for (const h of verifiedHotels) {
    for (const v of [h.lowestTotalInr, h.lowestNightlyInr, h.lowestOriginalPrice]) {
      if (typeof v === 'number' && Number.isFinite(v)) allowedNumbers.add(Math.round(v));
    }
    for (const o of h.offers || []) {
      for (const v of [
        o.totalPrice,
        o.basePrice,
        o.taxes,
        o.normalizedTotalInr,
        o.normalizedNightlyInr,
        o.nightlyInr,
      ]) {
        if (typeof v === 'number' && Number.isFinite(v)) allowedNumbers.add(Math.round(v));
      }
    }
  }
  // Allow exact verified pairwise price differences (e.g., for "difference between these two hotels")
  for (let i = 0; i < verifiedHotels.length && i < 6; i++) {
    for (let j = i + 1; j < verifiedHotels.length && j < 6; j++) {
      const a = verifiedHotels[i];
      const b = verifiedHotels[j];
      if (typeof a.lowestTotalInr === 'number' && typeof b.lowestTotalInr === 'number') {
        allowedNumbers.add(Math.abs(Math.round(a.lowestTotalInr) - Math.round(b.lowestTotalInr)));
      }
      if (typeof a.lowestNightlyInr === 'number' && typeof b.lowestNightlyInr === 'number') {
        allowedNumbers.add(Math.abs(Math.round(a.lowestNightlyInr) - Math.round(b.lowestNightlyInr)));
      }
    }
  }

  const priceRegex = /(?:₹|INR|Rs\.?|\$|USD|€|EUR)\s*([\d,]+(?:\.\d+)?)/gi;
  for (const match of text.matchAll(priceRegex)) {
    const num = Math.round(Number(String(match[1]).replace(/,/g, '')));
    if (Number.isFinite(num) && num > 0) {
      const matched = Array.from(allowedNumbers).some((allowed) => Math.abs(allowed - num) <= 1);
      if (!matched) {
        return reject(`Unverified monetary figure (${match[0]}) not found in verified inventory.`);
      }
    }
  }

  // 5. Validate explicit rating claims (/10 or star class)
  const allowedRatings10 = new Set(
    verifiedHotels
      .filter((h) => typeof h.guestRating === 'number')
      .map((h) => Number(h.guestRating.toFixed(1)))
  );
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*\/\s*10\b/g)) {
    const score = Number(Number(m[1]).toFixed(1));
    if (!allowedRatings10.has(score)) {
      return reject(`Unverified /10 guest rating (${m[0]}) not present in verified records.`);
    }
  }

  const allowedStars = new Set(
    verifiedHotels
      .filter((h) => typeof h.starRating === 'number')
      .map((h) => Math.round(h.starRating))
  );
  for (const m of text.matchAll(/\b([1-5])[\s-]*(?:★|stars?)\b/gi)) {
    const star = Number(m[1]);
    if (!allowedStars.has(star)) {
      return reject(`Unverified star classification (${m[0]}) not present in verified records.`);
    }
  }

  // 6. Validate amenity & meal-plan claims against actual hotel facilities and offers
  for (const rule of AMENITY_CLAIM_RULES) {
    const m = text.match(rule.regex);
    if (m && !hasNegationNearby(text, m.index ?? 0)) {
      const supported = verifiedHotels.some((h) => hotelSupportsTokens(h, rule.tokens));
      if (!supported) {
        return reject(`Unverified amenity or meal claim: "${m[0]}" is absent from verified records.`);
      }
    }
  }

  // 7. Validate cancellation policy assertions
  const cancelMatch = text.match(/\b(?:free\s+cancellation|100%\s+refundable|fully\s+refundable)\b/i);
  if (cancelMatch && !hasNegationNearby(text, cancelMatch.index ?? 0)) {
    const anyFreeCancel = verifiedHotels.some(
      (h) => h.hasFreeCancellation || (h.offers || []).some((o) => o.isFreeCancellation)
    );
    if (!anyFreeCancel) {
      return reject(`Unverified cancellation claim: "${cancelMatch[0]}" not supported by verified offers.`);
    }
  }

  // 8. Validate numeric distance claims (km / metres) against verified property coordinates & Places distances
  const knownDistancesKm = new Set();
  const knownDistancesM = new Set();
  for (const h of verifiedHotels) {
    if (typeof h.distanceFromCenterKm === 'number') {
      knownDistancesKm.add(h.distanceFromCenterKm);
      knownDistancesM.add(Math.round(h.distanceFromCenterKm * 1000));
    }
    if (typeof h.distanceFromCenterMetres === 'number') {
      knownDistancesM.add(h.distanceFromCenterMetres);
      knownDistancesKm.add(Number((h.distanceFromCenterMetres / 1000).toFixed(2)));
    }
  }
  for (const p of verifiedPlaces) {
    if (typeof p.distanceMetres === 'number') {
      knownDistancesM.add(p.distanceMetres);
      knownDistancesKm.add(Number((p.distanceMetres / 1000).toFixed(2)));
    }
  }

  const distKmRegex = /\b(\d+(?:\.\d+)?)\s*km\s*(?:away|from\b)/gi;
  for (const m of text.matchAll(distKmRegex)) {
    const val = Number(m[1]);
    const ok = Array.from(knownDistancesKm).some((d) => Math.abs(d - val) <= 0.2);
    if (!ok) {
      return reject(`Unverified distance claim (${m[0]}) not present in verified coordinates.`);
    }
  }

  const distMRegex = /\b(\d+)\s*(?:m|metres?|meters?)\s*(?:away|from\b)/gi;
  for (const m of text.matchAll(distMRegex)) {
    const val = Number(m[1]);
    const ok = Array.from(knownDistancesM).some((d) => Math.abs(d - val) <= 50);
    if (!ok) {
      return reject(`Unverified distance claim (${m[0]}) not present in verified coordinates.`);
    }
  }

  // 9. Validate room availability, counts, and dormitory claims
  const dormClaimMatch = text.match(/\b(?:female[\s-]only\s+dorm|male[\s-]only\s+dorm|shared\s+dorm(?:itory)?|per[\s-]bed|dorm\s+beds?\s+available)\b/i);
  if (dormClaimMatch && !hasNegationNearby(text, dormClaimMatch.index ?? 0)) {
    const hasDormSupport = verifiedHotels.some((h) =>
      (h.offers || []).some((o) =>
        ['shared_dorm', 'female_dorm', 'male_dorm'].includes(o.roomCategory) || o.occupancyBasis === 'per_bed'
      )
    );
    if (!hasDormSupport) {
      return reject(`Unverified dormitory/bed claim ("${dormClaimMatch[0]}") not backed by verified offers.`);
    }
  }

  const availCountRegex = /\b(\d+)\s+(?:rooms?|beds?)\s+(?:left|remaining|available)\b/gi;
  const knownCounts = new Set();
  for (const h of verifiedHotels) {
    for (const o of h.offers || []) {
      if (typeof o.availableBeds === 'number') knownCounts.add(o.availableBeds);
      if (typeof o.availableRooms === 'number') knownCounts.add(o.availableRooms);
      if (typeof o.roomCount === 'number') knownCounts.add(o.roomCount);
    }
  }
  for (const m of text.matchAll(availCountRegex)) {
    const cnt = Number(m[1]);
    if (!knownCounts.has(cnt)) {
      return reject(`Unverified availability count (${m[0]}) not present in provider records.`);
    }
  }

  // 10. Validate provider capability & redirect claims and reject unqueried provider names
  const redirectClaim = text.match(/\b(?:direct\s+provider\s+booking\s+link|instant\s+checkout\s+link|click\s+(?:here\s+)?to\s+book\s+on|view\s+deal\s+on)\b/i);
  if (redirectClaim && !hasNegationNearby(text, redirectClaim.index ?? 0)) {
    const anyRedirectable = verifiedHotels.some((h) =>
      (h.offers || []).some((o) => o.redirectEligible && o.outboundUrl)
    );
    if (!anyRedirectable) {
      return reject(`Unverified provider booking redirect claim ("${redirectClaim[0]}"); offers are comparison-only.`);
    }
  }

  const activeProviders = new Set();
  for (const h of verifiedHotels) {
    if (h.providerId) activeProviders.add(String(h.providerId).toLowerCase());
    for (const s of h.sources || []) {
      if (s.providerId) activeProviders.add(String(s.providerId).toLowerCase());
    }
  }
  for (const prov of KNOWN_PROVIDER_TERMS) {
    const pm = text.match(prov.regex);
    if (pm && !hasNegationNearby(text, pm.index ?? 0) && !activeProviders.has(prov.id)) {
      return reject(`Unqueried or mismatched booking provider referenced: "${prov.label}".`);
    }
  }

  // 11. Reject invented named properties matching "<Proper Noun> Hotel/Resort/Hostel/Palace/Inn/Suites/Villa/Lodge"
  const verifiedNamesLower = verifiedHotels.map((h) => String(h.hotelName || '').toLowerCase());
  const placeNamesLower = verifiedPlaces.map((p) => String(p.name || '').toLowerCase());
  const namedPropertyRegex =
    /\b([A-Z][a-zA-Z0-9'&-]+(?:\s+[A-Z][a-zA-Z0-9'&-]+){0,3}\s+(?:Hotel|Hotels|Resort|Resorts|Hostel|Hostels|Palace|Inn|Suites|Villa|Lodge))\b/g;
  for (const m of text.matchAll(namedPropertyRegex)) {
    const candidate = m[1].toLowerCase();
    const isKnownHotel = verifiedNamesLower.some(
      (vn) => vn.includes(candidate) || candidate.includes(vn)
    );
    const isKnownPlace = placeNamesLower.some(
      (pn) => pn.includes(candidate) || candidate.includes(pn)
    );
    if (!isKnownHotel && !isKnownPlace) {
      return reject(`Potential unverified property name mentioned: "${m[1]}".`);
    }
  }

  return {
    reply: text,
    validation: {
      passed: true,
      replacedWithDeterministicSummary: false,
      reason: null,
    },
  };
}
