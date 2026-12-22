import crypto from 'node:crypto';
import { calculateDistanceMetres } from '../utils/geo.js';

const STOP_WORDS = new Set([
  'hotel',
  'hotels',
  'resort',
  'resorts',
  'palace',
  'inn',
  'suites',
  'suite',
  'heritage',
  'grand',
  'royal',
  'the',
  'and',
  'by',
  'at',
  'of',
]);

export function normalizeTextTokens(value = '', cityToStrip = '') {
  const cityToken = String(cityToStrip || '').trim().toLowerCase();
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP_WORDS.has(t) && (!cityToken || t !== cityToken));
}

export function jaccardSimilarity(tokensA, tokensB) {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersection / union;
}

export function deduplicateOffers(offers = []) {
  const byKey = new Map();

  for (const offer of offers) {
    if (!offer) continue;
    const fingerprint = offer.offerId
      ? `${offer.providerId}::id::${offer.offerId}`
      : [
          offer.providerId,
          offer.providerHotelId,
          String(offer.roomType || '').toLowerCase(),
          String(offer.boardCode || 'RO').toUpperCase(),
          String(offer.roomCategory || 'private_room'),
          offer.checkIn,
          offer.checkOut,
          offer.guestCount,
          offer.roomCount,
          offer.totalPrice,
          offer.currency,
          String(offer.cancellationPolicy || '').toLowerCase(),
        ].join('|');

    const existing = byKey.get(fingerprint);
    if (!existing) {
      byKey.set(fingerprint, offer);
      continue;
    }

    // Prefer live CheckRate-verified offers over unverified search quotes
    if (!existing.rateVerified && offer.rateVerified) {
      byKey.set(fingerprint, offer);
    } else if (existing.isCached && !offer.isCached) {
      byKey.set(fingerprint, offer);
    }
  }

  return Array.from(byKey.values());
}

export function evaluateHotelMatch(hotelA, hotelB) {
  if (hotelA.providerId === hotelB.providerId && hotelA.providerHotelId === hotelB.providerHotelId) {
    return { shouldMerge: true, confidence: 1.0, reasons: ['identical_provider_id'] };
  }

  if (hotelA.giataId && hotelB.giataId && String(hotelA.giataId) === String(hotelB.giataId)) {
    return { shouldMerge: true, confidence: 0.99, reasons: ['verified_giata_id'] };
  }

  // Never merge conflicting explicit accommodation types (e.g. a hostel vs a resort)
  if (
    hotelA.accommodationTypeCode &&
    hotelB.accommodationTypeCode &&
    hotelA.propertyType !== hotelB.propertyType
  ) {
    return {
      shouldMerge: false,
      confidence: 0,
      reasons: [`property_type_mismatch_${hotelA.propertyType}_vs_${hotelB.propertyType}`],
    };
  }

  const reasons = [];
  let score = 0;

  let distanceMetres = null;
  const hasCoords =
    typeof hotelA.latitude === 'number' &&
    typeof hotelA.longitude === 'number' &&
    typeof hotelB.latitude === 'number' &&
    typeof hotelB.longitude === 'number';

  if (hasCoords) {
    distanceMetres = calculateDistanceMetres(
      hotelA.latitude,
      hotelA.longitude,
      hotelB.latitude,
      hotelB.longitude
    );
    // Reject distinct distant hotels even with identical brand/name strings
    if (distanceMetres > 120) {
      return {
        shouldMerge: false,
        confidence: 0,
        reasons: [`coordinates_too_far_${distanceMetres}m`],
      };
    }
    if (distanceMetres <= 35) {
      score += 0.5;
      reasons.push(`geo_exact_${distanceMetres}m`);
    } else if (distanceMetres <= 80) {
      score += 0.42;
      reasons.push(`geo_close_${distanceMetres}m`);
    } else {
      score += 0.3;
      reasons.push(`geo_nearby_${distanceMetres}m`);
    }
  }

  // Distinctive name similarity (require strong token overlap so adjacent hotels on the same street don't merge)
  const tokensA = normalizeTextTokens(hotelA.hotelName, hotelA.city);
  const tokensB = normalizeTextTokens(hotelB.hotelName, hotelB.city);
  const nameSim = jaccardSimilarity(tokensA, tokensB);
  const sharedDistinctive = tokensA.some((t) => tokensB.includes(t));
  score += nameSim * 0.35;
  if (nameSim > 0) reasons.push(`name_similarity_${nameSim.toFixed(2)}`);

  const sameCity =
    hotelA.city &&
    hotelB.city &&
    hotelA.city.trim().toLowerCase() === hotelB.city.trim().toLowerCase();
  if (!sameCity && !hasCoords) {
    return { shouldMerge: false, confidence: 0, reasons: ['city_mismatch'] };
  }

  const addrSim = jaccardSimilarity(
    normalizeTextTokens(hotelA.address, hotelA.city),
    normalizeTextTokens(hotelB.address, hotelB.city)
  );
  score += addrSim * 0.25;
  if (addrSim > 0) reasons.push(`address_similarity_${addrSim.toFixed(2)}`);

  // Guard against adjacent properties sharing one generic word on the same street
  const hasHighNameAndGeo = nameSim >= 0.72 && distanceMetres !== null && distanceMetres <= 80;
  const hasExactGeoAddrAndName =
    distanceMetres !== null && distanceMetres <= 35 && nameSim >= 0.5 && addrSim >= 0.6;
  const hasHighNameAndAddr = nameSim >= 0.8 && addrSim >= 0.65;
  const shouldMerge =
    score >= 0.82 &&
    sharedDistinctive &&
    (hasHighNameAndGeo || hasExactGeoAddrAndName || hasHighNameAndAddr);

  return {
    shouldMerge,
    confidence: Number(Math.min(1, score).toFixed(2)),
    reasons,
  };
}

export function mergeVerifiedHotels(normalizedHotels = []) {
  const groups = [];

  for (const candidate of normalizedHotels) {
    let matchedGroup = null;
    let bestEvaluation = null;

    for (const group of groups) {
      const evaluation = evaluateHotelMatch(group, candidate);
      if (
        evaluation.shouldMerge &&
        (!bestEvaluation || evaluation.confidence > bestEvaluation.confidence)
      ) {
        matchedGroup = group;
        bestEvaluation = evaluation;
      }
    }

    if (!matchedGroup) {
      groups.push({
        ...candidate,
        offers: deduplicateOffers(candidate.offers || []),
        matchConfidence: 1,
        matchStatus: 'single_provider',
        matchEvidence: [],
      });
    } else {
      const target = matchedGroup;
      const hash = crypto
        .createHash('sha1')
        .update(`${target.hotelName}|${target.city}`.toLowerCase())
        .digest('hex')
        .slice(0, 10);

      if (target.sources.length === 1) {
        target.internalHotelId = `matched__${hash}`;
      }

      const alreadyHasSource = target.sources.some(
        (s) => s.providerId === candidate.providerId && s.providerHotelId === candidate.providerHotelId
      );
      if (!alreadyHasSource) {
        target.sources.push(...candidate.sources);
      }

      target.offers = deduplicateOffers([...(target.offers || []), ...(candidate.offers || [])]);

      if (!target.description && candidate.description) target.description = candidate.description;
      if (candidate.accommodationTypeCode && !target.accommodationTypeCode) {
        target.propertyType = candidate.propertyType;
        target.propertyTypeLabel = candidate.propertyTypeLabel;
        target.accommodationTypeCode = candidate.accommodationTypeCode;
      }
      if (target.images.length === 0 && candidate.images.length > 0) target.images = candidate.images;
      if (target.starRating === null && candidate.starRating !== null) {
        target.starRating = candidate.starRating;
        target.starRatingSource = candidate.starRatingSource;
      }
      if (target.guestRating === null && candidate.guestRating !== null) {
        target.guestRating = candidate.guestRating;
        target.guestRatingScale = candidate.guestRatingScale;
        target.guestRatingSource = candidate.guestRatingSource;
        target.reviewCount = candidate.reviewCount;
      }
      target.rating = target.guestRating ?? target.starRating ?? candidate.rating ?? null;
      target.ratingSource = target.guestRatingSource ?? target.starRatingSource ?? candidate.ratingSource ?? null;

      const amenitySet = new Set([...(target.amenities || []), ...(candidate.amenities || [])]);
      target.amenities = Array.from(amenitySet);
      target.matchConfidence = bestEvaluation.confidence;
      target.matchStatus = 'matched_multi_provider';
      target.matchEvidence = Array.from(new Set([...(target.matchEvidence || []), ...bestEvaluation.reasons]));
    }
  }

  return groups;
}
