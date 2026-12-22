import { env } from '../config/env.js';
import { calculateNights } from '../utils/currency.js';
import { calculateDistanceMetres } from '../utils/geo.js';

export const DEFAULT_SCORE_WEIGHTS = {
  price: 40,
  guestRating: 30,
  facilities: 15,
  location: 15,
};

const STAY_TYPE_MAP = {
  hotels: 'hotel',
  hotel: 'hotel',
  hostels: 'hostel',
  hostel: 'hostel',
  resorts: 'resort',
  resort: 'resort',
  apartments: 'apartment',
  apartment: 'apartment',
  guesthouses: 'guesthouse',
  guesthouse: 'guesthouse',
};

export function isLiveComparableOffer(offer) {
  if (!offer || offer.isCached || offer.isHistorical) return false;
  return (
    offer.availabilityStatus === 'AVAILABLE' ||
    offer.availabilityStatus === 'RECHECK_REQUIRED' ||
    offer.availabilityStatus === 'PRICE_CHANGED'
  );
}

export function resolveScoreWeights(overrideWeights = {}) {
  const raw = {
    price: Number(overrideWeights.price ?? env.scoreWeights?.price ?? DEFAULT_SCORE_WEIGHTS.price),
    guestRating: Number(
      overrideWeights.guestRating ?? env.scoreWeights?.guestRating ?? DEFAULT_SCORE_WEIGHTS.guestRating
    ),
    facilities: Number(
      overrideWeights.facilities ?? env.scoreWeights?.facilities ?? DEFAULT_SCORE_WEIGHTS.facilities
    ),
    location: Number(
      overrideWeights.location ?? env.scoreWeights?.location ?? DEFAULT_SCORE_WEIGHTS.location
    ),
  };

  return {
    price: Number.isFinite(raw.price) && raw.price >= 0 ? raw.price : 40,
    guestRating: Number.isFinite(raw.guestRating) && raw.guestRating >= 0 ? raw.guestRating : 30,
    facilities: Number.isFinite(raw.facilities) && raw.facilities >= 0 ? raw.facilities : 15,
    location: Number.isFinite(raw.location) && raw.location >= 0 ? raw.location : 15,
  };
}

export function calculateStaySmartScore(hotel, { medianTotalInr = null, weights = DEFAULT_SCORE_WEIGHTS } = {}) {
  const maxTotal = weights.price + weights.guestRating + weights.facilities + weights.location;
  const missingComponents = [];

  // A. Price competitiveness (40%) using comparable verified INR total-stay prices
  let priceComp = { score: null, max: weights.price, available: false, reason: 'Comparable verified INR total unavailable' };
  if (typeof hotel.lowestTotalInr === 'number' && Number.isFinite(hotel.lowestTotalInr) && hotel.lowestTotalInr > 0) {
    if (medianTotalInr && medianTotalInr > 0) {
      const ratio = medianTotalInr / hotel.lowestTotalInr;
      const pts = Math.min(weights.price, Math.max(4, Math.round(ratio * (weights.price * 0.65))));
      priceComp = { score: pts, max: weights.price, available: true, reason: 'Comparable INR total vs search median' };
    } else {
      priceComp = {
        score: Math.round(weights.price * 0.7),
        max: weights.price,
        available: true,
        reason: 'Single comparable INR total',
      };
    }
  } else {
    missingComponents.push('price');
  }

  // B. Guest rating (30%) strictly from actual guestReview rating — NEVER star classification
  let guestComp = { score: null, max: weights.guestRating, available: false, reason: 'Guest review rating unavailable from provider' };
  if (typeof hotel.guestRating === 'number' && Number.isFinite(hotel.guestRating) && hotel.guestRating >= 0) {
    const scale = Number(hotel.guestRatingScale) || (hotel.guestRating > 5 ? 10 : 5);
    const ratio = Math.max(0, Math.min(1, hotel.guestRating / scale));
    guestComp = {
      score: Math.round(ratio * weights.guestRating),
      max: weights.guestRating,
      available: true,
      reason: `${hotel.guestRating}/${scale} (${hotel.guestRatingSource || 'Verified Guest Reviews'})`,
    };
  } else {
    missingComponents.push('guest rating');
  }

  // C. Facilities (15%) strictly from verified amenities supplied by providers
  let facilitiesComp = { score: null, max: weights.facilities, available: false, reason: 'Amenities metadata not supplied by provider' };
  if (Array.isArray(hotel.amenities) && hotel.amenities.length > 0) {
    const ratio = Math.min(1, hotel.amenities.length / 10);
    const pts = Math.round(ratio * weights.facilities);
    facilitiesComp = {
      score: pts,
      max: weights.facilities,
      available: true,
      reason: `${hotel.amenities.length} verified provider facilities`,
    };
  } else {
    missingComponents.push('facilities');
  }

  // D. Location (15%) strictly from verified coordinate distance to searched destination
  let locationComp = { score: null, max: weights.location, available: false, reason: 'Verified property distance unavailable' };
  if (typeof hotel.distanceFromCenterKm === 'number' && Number.isFinite(hotel.distanceFromCenterKm) && hotel.distanceFromCenterKm >= 0) {
    const pts = Math.round(Math.max(0, Math.min(weights.location, weights.location - hotel.distanceFromCenterKm * (weights.location / 12))));
    locationComp = {
      score: pts,
      max: weights.location,
      available: true,
      reason: `${hotel.distanceFromCenterKm} km from searched center`,
    };
  } else {
    missingComponents.push('location');
  }

  const components = [priceComp, guestComp, facilitiesComp, locationComp];
  const availableMax = components.reduce((sum, c) => (c.available ? sum + c.max : sum), 0);
  const earnedTotal = components.reduce((sum, c) => (c.available && typeof c.score === 'number' ? sum + c.score : sum), 0);

  const isComplete = availableMax === maxTotal && maxTotal > 0;
  const status =
    !priceComp.available && availableMax === 0
      ? 'unavailable'
      : isComplete
        ? 'complete'
        : availableMax > 0
          ? 'incomplete'
          : 'unavailable';

  const finalScore = isComplete ? Math.round(earnedTotal) : null;
  const normalizedOutOf100 = availableMax > 0 ? Math.round((earnedTotal / availableMax) * 100) : null;

  return {
    score: finalScore,
    partialScore: availableMax > 0 ? Math.round(earnedTotal) : null,
    availableMax,
    maxTotal,
    normalizedOutOf100,
    status,
    isComplete,
    missingComponents,
    summaryLabel:
      status === 'complete'
        ? `${finalScore}/${maxTotal}`
        : status === 'incomplete'
          ? `Incomplete (${Math.round(earnedTotal)}/${availableMax} verified — missing ${missingComponents.join(', ')})`
          : 'Score unavailable',
    weights,
    breakdown: {
      price: priceComp,
      guestRating: guestComp,
      facilities: facilitiesComp,
      location: locationComp,
    },
    explanation: `Calculated from comparable INR price (${weights.price}%), verified guest rating (${weights.guestRating}%), verified facilities (${weights.facilities}%), and distance to searched destination (${weights.location}%). Missing metrics are omitted rather than invented.`,
  };
}

export function enrichAndFilterVerifiedHotels(hotels = [], criteria = {}) {
  const nights = calculateNights(criteria.checkIn, criteria.checkOut);
  const weights = resolveScoreWeights(criteria.scoreWeights);
  const {
    coordinates = null,
    stayType = 'All Stays',
    propertyTypes = [],
    budgets = [],
    minBudget,
    maxBudget,
    minRating = 0,
    minStarRating = 0,
    minGuestRating = 0,
    roomCategory = 'all',
    roomTypeQuery = '',
    cancellationPolicy = 'all',
    mealPlan = 'all',
    maxDistanceKm,
    amenities = [],
    sortBy = 'recommended',
    page = 1,
    limit = 20,
  } = criteria;

  // First pass: extract live offers, compute distance and strictly separated INR vs original-currency totals
  const prelim = hotels.map((hotel) => {
    const allIncoming = Array.isArray(hotel.offers) ? hotel.offers : [];
    const liveOffers = allIncoming
      .filter(isLiveComparableOffer)
      .sort((a, b) => {
        const aVer = typeof a.normalizedTotalInr === 'number' && a.fxVerified;
        const bVer = typeof b.normalizedTotalInr === 'number' && b.fxVerified;
        if (aVer && bVer) return a.normalizedTotalInr - b.normalizedTotalInr;
        if (aVer) return -1;
        if (bVer) return 1;
        return 0;
      });

    const archivedFromOffers = allIncoming.filter((o) => !isLiveComparableOffer(o));
    const existingHistorical = Array.isArray(hotel.historicalOffers) ? hotel.historicalOffers : [];
    const historicalOffers = [...archivedFromOffers, ...existingHistorical].map((o) => ({
      ...o,
      isHistorical: true,
      isCached: Boolean(o.isCached || o.availabilityStatus === 'UNVERIFIED_CACHED'),
    }));

    const fxVerifiedOffers = liveOffers.filter(
      (o) => o.fxVerified === true && typeof o.normalizedTotalInr === 'number' && Number.isFinite(o.normalizedTotalInr)
    );
    const lowestInrOffer = fxVerifiedOffers[0] || null;
    const highestInrOffer = fxVerifiedOffers[fxVerifiedOffers.length - 1] || lowestInrOffer;
    const bestOffer = lowestInrOffer || liveOffers[0] || null;

    const lowestTotalInr = lowestInrOffer ? lowestInrOffer.normalizedTotalInr : null;
    const highestTotalInr = highestInrOffer ? highestInrOffer.normalizedTotalInr : lowestTotalInr;
    const lowestNightlyInr = lowestTotalInr !== null ? Math.round(lowestTotalInr / nights) : null;
    const lowestNightlyOriginal = bestOffer
      ? Number((Number(bestOffer.totalPrice) / nights).toFixed(2))
      : null;
    const savingsInr =
      lowestTotalInr !== null && highestTotalInr !== null
        ? Math.max(0, highestTotalInr - lowestTotalInr)
        : 0;

    const priceComparable = lowestTotalInr !== null;
    const comparisonLimitation =
      !priceComparable && liveOffers.length > 0
        ? `Live INR exchange rate unavailable for ${liveOffers[0].currency}; displaying original provider currency without cross-currency ranking.`
        : null;

    let distanceFromCenterMetres = hotel.distanceFromCenterMetres ?? null;
    if (
      distanceFromCenterMetres === null &&
      coordinates &&
      typeof coordinates.latitude === 'number' &&
      typeof coordinates.longitude === 'number' &&
      typeof hotel.latitude === 'number' &&
      typeof hotel.longitude === 'number'
    ) {
      distanceFromCenterMetres = calculateDistanceMetres(
        coordinates.latitude,
        coordinates.longitude,
        hotel.latitude,
        hotel.longitude
      );
    }
    const distanceFromCenterKm =
      typeof distanceFromCenterMetres === 'number'
        ? Number((distanceFromCenterMetres / 1000).toFixed(2))
        : hotel.distanceFromCenterKm ?? null;

    const roomCategoriesAvailable = Array.from(
      new Set(liveOffers.map((o) => o.roomCategory).filter(Boolean))
    );
    const boardOptionsAvailable = Array.from(
      new Set(liveOffers.map((o) => o.boardCode).filter(Boolean))
    );
    const hasFreeCancellation = liveOffers.some((o) => o.isFreeCancellation);

    return {
      ...hotel,
      nights,
      offers: liveOffers,
      historicalOffers,
      isLiveAvailability: liveOffers.length > 0 && Boolean(hotel.isLiveAvailability ?? true),
      priceComparable,
      comparisonLimitation,
      lowestTotalInr,
      highestTotalInr,
      lowestNightlyInr,
      lowestNightlyOriginal,
      lowestOriginalPrice: bestOffer ? bestOffer.totalPrice : null,
      lowestOriginalCurrency: bestOffer ? bestOffer.currency : null,
      savingsInr,
      distanceFromCenterMetres,
      distanceFromCenterKm,
      roomCategoriesAvailable,
      boardOptionsAvailable,
      hasFreeCancellation,
      providerCount: new Set(liveOffers.map((o) => o.providerId)).size || hotel.sources?.length || 1,
    };
  });

  // Compute reference median total INR ONLY from verified-INR properties
  const validTotals = prelim
    .map((h) => h.lowestTotalInr)
    .filter((n) => typeof n === 'number' && n > 0)
    .sort((a, b) => a - b);
  const medianTotalInr =
    validTotals.length > 0 ? validTotals[Math.floor(validTotals.length / 2)] : null;

  // Second pass: calculate strict 40/30/15/15 StaySmart Score & value efficiency
  const enriched = prelim.map((hotel) => {
    const staySmartScore = calculateStaySmartScore(hotel, { medianTotalInr, weights });
    const priceVal = staySmartScore.breakdown.price.score ?? 0;
    const guestVal = staySmartScore.breakdown.guestRating.score ?? 0;
    const flexBonus = hotel.hasFreeCancellation ? 10 : 0;
    const valueScore = Number((priceVal * 1.5 + guestVal + flexBonus).toFixed(1));

    return {
      ...hotel,
      staySmartScore,
      comparisonScore: staySmartScore.score ?? staySmartScore.normalizedOutOf100 ?? 0,
      valueScore,
    };
  });

  // Filters
  const requestedTypes = new Set(
    (Array.isArray(propertyTypes) ? propertyTypes : [])
      .map((t) => STAY_TYPE_MAP[String(t).toLowerCase()] || String(t).toLowerCase())
      .filter(Boolean)
  );
  const mappedStayType = STAY_TYPE_MAP[String(stayType || '').trim().toLowerCase()];
  if (mappedStayType) {
    requestedTypes.add(mappedStayType);
  }

  const roomNeedle = String(roomTypeQuery || '').trim().toLowerCase();

  const filtered = enriched.filter((hotel) => {
    if (requestedTypes.size > 0 && !requestedTypes.has(String(hotel.propertyType || 'hotel').toLowerCase())) {
      return false;
    }

    // FIX 2: Never silently compare/reject unconvertible-FX properties against INR budgets!
    if (hotel.priceComparable) {
      if (typeof minBudget === 'number' && hotel.lowestNightlyInr < minBudget) {
        return false;
      }
      if (typeof maxBudget === 'number' && hotel.lowestNightlyInr > maxBudget) {
        return false;
      }
      if (Array.isArray(budgets) && budgets.length > 0) {
        const matchesBudget = budgets.some((bucket) => {
          if (bucket === 'low') return hotel.lowestNightlyInr < 8000;
          if (bucket === 'mid') return hotel.lowestNightlyInr >= 8000 && hotel.lowestNightlyInr <= 18500;
          if (bucket === 'high') return hotel.lowestNightlyInr > 18500;
          return false;
        });
        if (!matchesBudget) return false;
      }
    }

    if (minStarRating > 0 && (hotel.starRating === null || hotel.starRating < minStarRating)) {
      return false;
    }

    if (minGuestRating > 0) {
      const normalizedGuest10 =
        typeof hotel.guestRating === 'number'
          ? (Number(hotel.guestRatingScale) === 5 ? hotel.guestRating * 2 : hotel.guestRating)
          : null;
      if (normalizedGuest10 === null || normalizedGuest10 < minGuestRating) {
        return false;
      }
    }

    if (minRating > 0 && (hotel.rating === null || hotel.rating < minRating)) {
      return false;
    }

    if (typeof maxDistanceKm === 'number') {
      if (hotel.distanceFromCenterKm === null || hotel.distanceFromCenterKm > maxDistanceKm) {
        return false;
      }
    }

    if (roomCategory && roomCategory !== 'all') {
      if (!hotel.offers.some((o) => o.roomCategory === roomCategory)) {
        return false;
      }
    }

    if (roomNeedle) {
      if (!hotel.offers.some((o) => String(o.roomType || '').toLowerCase().includes(roomNeedle))) {
        return false;
      }
    }

    if (cancellationPolicy === 'free_cancellation' && !hotel.hasFreeCancellation) {
      return false;
    }
    if (
      cancellationPolicy === 'non_refundable' &&
      !hotel.offers.some((o) => !o.isFreeCancellation)
    ) {
      return false;
    }

    if (mealPlan && mealPlan !== 'all') {
      if (!hotel.offers.some((o) => String(o.boardCode || '').toUpperCase() === mealPlan)) {
        return false;
      }
    }

    if (Array.isArray(amenities) && amenities.length > 0) {
      const hotelAmenities = (hotel.amenities || []).map((a) => String(a).toLowerCase());
      const hasAll = amenities.every((reqAm) => {
        const needle = String(reqAm).toLowerCase().replace('_', ' ');
        return (
          hotelAmenities.some((ha) => ha.includes(needle) || ha.includes(reqAm.toLowerCase())) ||
          (reqAm === 'free_cancellation' && hotel.hasFreeCancellation) ||
          (reqAm === 'breakfast' &&
            hotel.offers.some(
              (o) =>
                ['BB', 'HB', 'FB', 'AI', 'CB', 'AB'].includes(String(o.boardCode || '').toUpperCase()) ||
                /breakfast|half board|full board|all inclusive/i.test(o.boardType || '')
            ))
        );
      });
      if (!hasAll) return false;
    }

    return true;
  });

  // Stable sorting with strict currency isolation
  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'price_asc') {
      const aHas = typeof a.lowestTotalInr === 'number';
      const bHas = typeof b.lowestTotalInr === 'number';
      if (aHas && bHas) return a.lowestTotalInr - b.lowestTotalInr;
      if (aHas) return -1;
      if (bHas) return 1;
      return String(a.internalHotelId).localeCompare(String(b.internalHotelId));
    }
    if (sortBy === 'price_desc') {
      const aHas = typeof a.lowestTotalInr === 'number';
      const bHas = typeof b.lowestTotalInr === 'number';
      if (aHas && bHas) return b.lowestTotalInr - a.lowestTotalInr;
      if (aHas) return -1;
      if (bHas) return 1;
      return String(a.internalHotelId).localeCompare(String(b.internalHotelId));
    }
    if (sortBy === 'guest_rating_desc') {
      const aGuest = typeof a.guestRating === 'number' ? (a.guestRatingScale === 5 ? a.guestRating * 2 : a.guestRating) : -1;
      const bGuest = typeof b.guestRating === 'number' ? (b.guestRatingScale === 5 ? b.guestRating * 2 : b.guestRating) : -1;
      if (bGuest !== aGuest) return bGuest - aGuest;
      return String(a.internalHotelId).localeCompare(String(b.internalHotelId));
    }
    if (sortBy === 'star_rating_desc') {
      const aStar = a.starRating ?? -1;
      const bStar = b.starRating ?? -1;
      if (bStar !== aStar) return bStar - aStar;
      return String(a.internalHotelId).localeCompare(String(b.internalHotelId));
    }
    if (sortBy === 'rating_desc') {
      const aVal = a.guestRating !== null ? (a.guestRatingScale === 5 ? a.guestRating * 2 : a.guestRating) : (a.starRating ?? -1);
      const bVal = b.guestRating !== null ? (b.guestRatingScale === 5 ? b.guestRating * 2 : b.guestRating) : (b.starRating ?? -1);
      if (bVal !== aVal) return bVal - aVal;
      return String(a.internalHotelId).localeCompare(String(b.internalHotelId));
    }
    if (sortBy === 'distance_asc') {
      return (a.distanceFromCenterMetres ?? Infinity) - (b.distanceFromCenterMetres ?? Infinity);
    }
    if (sortBy === 'best_value') {
      return (b.valueScore ?? 0) - (a.valueScore ?? 0);
    }
    // recommended / popularity
    return (b.comparisonScore ?? 0) - (a.comparisonScore ?? 0);
  });

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * limit;

  const pagedHotels = sorted.slice(offset, offset + limit);
  const totalOffersDisplayed = pagedHotels.reduce((s, h) => s + (h.offers?.length || 0), 0);
  const eligibleOffersCount = pagedHotels.reduce(
    (s, h) => s + (h.offers || []).filter((o) => o.redirectEligible).length,
    0
  );

  return {
    nights,
    scoreWeights: weights,
    summary: {
      totalOffersDisplayed,
      eligibleOffersCount,
    },
    pagination: {
      total,
      page: safePage,
      limit,
      totalPages,
    },
    hotels: pagedHotels,
  };
}
