import { formatINR } from '../utils/currency.js';

/**
 * Generates transparent, strictly factual explanations and comparison matrices from real inventory.
 */
export function buildHotelExplanation(hotel, intent = 'recommended') {
  const bestOffer = hotel.offers?.[0] || null;
  const parts = [];

  parts.push(
    `${hotel.propertyTypeLabel || 'Property'} from ${
      hotel.sources?.map((s) => s.providerName).join(', ') || hotel.providerId
    }.`
  );

  if (bestOffer) {
    const totalLabel =
      hotel.lowestTotalInr !== null && hotel.lowestTotalInr !== undefined
        ? `${formatINR(hotel.lowestTotalInr)} total (${formatINR(hotel.lowestNightlyInr)}/night)`
        : `${bestOffer.totalPrice} ${bestOffer.currency} total (live INR conversion unavailable)`;
    parts.push(
      `Stay ${bestOffer.checkIn} to ${bestOffer.checkOut}: ${totalLabel} for ${bestOffer.roomType} (${bestOffer.boardType}).`
    );
    parts.push(`Cancellation: ${bestOffer.cancellationPolicy}.`);
  }

  if (typeof hotel.distanceFromCenterKm === 'number') {
    parts.push(`${hotel.distanceFromCenterKm} km from searched center.`);
  }

  if (typeof hotel.guestRating === 'number') {
    parts.push(
      `Guest review: ${hotel.guestRating}/${hotel.guestRatingScale || 10}${
        hotel.guestRatingSource ? ` (${hotel.guestRatingSource})` : ''
      }.`
    );
  } else if (typeof hotel.starRating === 'number') {
    parts.push(`${hotel.starRating}★ official category (${hotel.starRatingSource || 'Provider Category'}).`);
  }

  if (hotel.staySmartScore) {
    parts.push(`StaySmart Score: ${hotel.staySmartScore.summaryLabel}.`);
  }

  if (intent === 'compare' || bestOffer) {
    const hasLink = (hotel.offers || []).some((o) => o.redirectEligible);
    parts.push(
      hasLink
        ? 'Direct provider booking link eligible.'
        : 'Comparison-only rate (external booking link currently unavailable).'
    );
  }

  return parts.join(' ');
}

export function buildComparisonMatrix(hotels = [], limit = 3) {
  return hotels.slice(0, limit).map((h) => {
    const best = h.offers?.[0] || null;
    return {
      hotelId: h.internalHotelId,
      hotelName: h.hotelName,
      propertyTypeLabel: h.propertyTypeLabel || 'Hotel',
      city: h.city,
      lowestTotalInr: h.lowestTotalInr ?? null,
      lowestNightlyInr: h.lowestNightlyInr ?? null,
      lowestOriginalPrice: h.lowestOriginalPrice ?? null,
      lowestOriginalCurrency: h.lowestOriginalCurrency ?? null,
      starRating: h.starRating ?? null,
      guestRating: h.guestRating ?? null,
      distanceFromCenterKm: h.distanceFromCenterKm ?? null,
      hasFreeCancellation: Boolean(h.hasFreeCancellation),
      roomType: best?.roomType || null,
      boardType: best?.boardType || null,
      amenitiesCount: (h.amenities || []).length,
      staySmartScore: h.staySmartScore?.summaryLabel || 'Unavailable',
      redirectEligible: (h.offers || []).some((o) => o.redirectEligible),
    };
  });
}

export function buildConversationalSummary({
  extracted = {},
  hotels = [],
  recommendations = [],
  comparisonMatrix = [],
  nearbyPlaces = [],
  providerError = null,
}) {
  if (!extracted.destination) {
    const rememberedParts = [];
    if (extracted.maxNightlyBudgetInr) {
      rememberedParts.push(`budget under ${formatINR(extracted.maxNightlyBudgetInr)}/night`);
    }
    if (extracted.stayType && extracted.stayType !== 'all') {
      rememberedParts.push(`stay type: ${extracted.stayType}`);
    }
    if (extracted.checkIn && extracted.checkOut) {
      rememberedParts.push(`dates ${extracted.checkIn} to ${extracted.checkOut}`);
    }
    const rememberedNote =
      rememberedParts.length > 0 ? ` (noting your preferences: ${rememberedParts.join(', ')})` : '';
    return `Tell me which destination you would like to stay in${rememberedNote} — for example Jaipur, Udaipur, Goa, Manali, or Mumbai — so I can retrieve live verified accommodation options.`;
  }

  if (providerError) {
    return `I extracted your search requirements for ${extracted.destination}, but live hotel inventory is currently unavailable (${providerError.code}: ${providerError.message}). StaySmart never generates fictional properties when provider APIs cannot respond.`;
  }

  if (hotels.length === 0) {
    const activeFilters = [];
    if (extracted.maxNightlyBudgetInr) {
      activeFilters.push(`max ${formatINR(extracted.maxNightlyBudgetInr)}/night`);
    }
    if (extracted.stayType && extracted.stayType !== 'all') {
      activeFilters.push(`type=${extracted.stayType}`);
    }
    if (extracted.cancellationPolicy === 'free_cancellation') {
      activeFilters.push('free cancellation');
    }
    if (extracted.mealPlan && extracted.mealPlan !== 'all') {
      activeFilters.push(`meal=${extracted.mealPlan}`);
    }
    const filterNote = activeFilters.length > 0 ? ` (${activeFilters.join(', ')})` : '';
    return `I searched authorized hotel providers for ${extracted.destination} (${extracted.checkIn} to ${extracted.checkOut}, ${extracted.adults} adults${
      extracted.children ? `, ${extracted.children} children` : ''
    }, ${extracted.rooms} room${extracted.rooms > 1 ? 's' : ''})${filterNote}, and found 0 matching properties. Try saying "any budget" or loosening meal/cancellation filters.`;
  }

  // Direct Q&A: cancellation or meal-plan policy questions
  if (extracted.intent === 'policy_question') {
    const target = recommendations[0]
      ? hotels.find((h) => h.internalHotelId === recommendations[0].hotelId) || hotels[0]
      : hotels[0];
    const targetOffers = target.offers || [];
    if (targetOffers.length === 0) {
      return `I inspected ${target.hotelName} in ${extracted.destination}, but no verified room offers with policy terms were returned by the provider for ${extracted.checkIn} to ${extracted.checkOut}.`;
    }
    const offerPolicies = targetOffers.slice(0, 3).map((o) => {
      const priceText =
        o.normalizedTotalInr !== null && o.normalizedTotalInr !== undefined
          ? formatINR(o.normalizedTotalInr)
          : `${o.totalPrice} ${o.currency}`;
      return `• ${o.roomType || 'Standard Room'} (${o.boardType || 'Room condition unspecified'}): ${
        o.cancellationPolicy || 'Cancellation policy unavailable from provider'
      } — ${priceText} total`;
    });
    const hasFree = targetOffers.some((o) => o.hasFreeCancellation);
    const headline = hasFree
      ? `Yes — ${target.hotelName} has verified offer(s) with free cancellation (subject to the exact deadline shown below):`
      : `Based on the verified provider offers returned for ${target.hotelName}, free cancellation is not confirmed on these rates:`;
    return `${headline}\n${offerPolicies.join('\n')}`;
  }

  // Direct Q&A: specific amenity inquiry (without hiding the target hotel)
  if (extracted.intent === 'amenity_question') {
    const target = recommendations[0]
      ? hotels.find((h) => h.internalHotelId === recommendations[0].hotelId) || hotels[0]
      : hotels[0];
    const queried =
      Array.isArray(extracted.queriedAmenities) && extracted.queriedAmenities.length > 0
        ? extracted.queriedAmenities
        : ['requested facilities'];
    const verifiedList = (target.amenities || []).map((a) => String(a));
    const matches = [];
    const unlisted = [];
    for (const q of queried) {
      const qLower = String(q).toLowerCase();
      const found = verifiedList.some(
        (a) => a.toLowerCase().includes(qLower) || (qLower === 'breakfast' && (target.offers || []).some((o) => /breakfast|half board|full board|all inclusive/i.test(String(o.boardType || ''))))
      );
      if (found) matches.push(q);
      else unlisted.push(q);
    }
    const parts = [`Verified facility check for ${target.hotelName}:`];
    if (matches.length > 0) {
      parts.push(`Confirmed in verified provider data: ${matches.join(', ')}.`);
    }
    if (unlisted.length > 0) {
      parts.push(
        `Not listed in verified provider data for these dates: ${unlisted.join(', ')} (provider amenity feeds may omit some facilities; verify directly on the provider offer before booking).`
      );
    }
    if (verifiedList.length > 0) {
      parts.push(`Listed amenities: ${verifiedList.slice(0, 6).join(', ')}.`);
    }
    return parts.join(' ');
  }

  if (extracted.intent === 'compare' && comparisonMatrix.length > 0) {
    const lines = comparisonMatrix.map((c, i) => {
      const priceStr =
        c.lowestTotalInr !== null
          ? `${formatINR(c.lowestTotalInr)} total (${formatINR(c.lowestNightlyInr)}/night)`
          : `${c.lowestOriginalPrice} ${c.lowestOriginalCurrency} total`;
      const ratingPart =
        typeof c.guestRating === 'number'
          ? `, guest rating ${c.guestRating}/10`
          : typeof c.starRating === 'number'
            ? `, ${c.starRating}★ category`
            : '';
      return `${i + 1}. ${c.hotelName} (${c.propertyTypeLabel}): ${priceStr}, ${
        c.hasFreeCancellation ? 'Free cancellation' : 'Penalty/non-refundable terms apply'
      }${c.boardType ? `, ${c.boardType}` : ''}${
        typeof c.distanceFromCenterKm === 'number' ? `, ${c.distanceFromCenterKm} km from center` : ''
      }${ratingPart}.`;
    });

    let deltaNote = '';
    if (
      comparisonMatrix.length >= 2 &&
      typeof comparisonMatrix[0].lowestTotalInr === 'number' &&
      typeof comparisonMatrix[1].lowestTotalInr === 'number'
    ) {
      const diff = Math.abs(comparisonMatrix[0].lowestTotalInr - comparisonMatrix[1].lowestTotalInr);
      const cheaper =
        comparisonMatrix[0].lowestTotalInr <= comparisonMatrix[1].lowestTotalInr
          ? comparisonMatrix[0].hotelName
          : comparisonMatrix[1].hotelName;
      deltaNote =
        diff > 0
          ? `\nPrice difference between top 2: ${cheaper} is ${formatINR(diff)} lower total stay price.`
          : `\nTop 2 options have the same verified total stay price (${formatINR(comparisonMatrix[0].lowestTotalInr)}).`;
    }

    return `Here is a verified side-by-side comparison of ${comparisonMatrix.length} properties in ${extracted.destination}:\n${lines.join('\n')}${deltaNote}`;
  }

  const top = recommendations[0] || hotels[0];
  const topOffer = hotels.find((h) => h.internalHotelId === (top.hotelId || top.internalHotelId))?.offers?.[0];
  const topPrice =
    top.lowestTotalInr !== null && top.lowestTotalInr !== undefined
      ? `${formatINR(top.lowestTotalInr)} total (${formatINR(top.lowestNightlyInr)}/night)`
      : `${top.lowestOriginalPrice} ${top.lowestOriginalCurrency} total`;

  const sortContext =
    extracted.sortBy === 'price_asc'
      ? 'Sorted by lowest verified total price. '
      : extracted.sortBy === 'distance_asc'
        ? `Sorted closest to ${extracted.landmark || 'city centre'}. `
        : '';

  const offerDetails = topOffer
    ? ` Best verified offer: ${topOffer.roomType || 'Standard Room'} (${topOffer.boardType || 'Room condition unspecified'}), ${
        topOffer.cancellationPolicy || 'cancellation terms on offer card'
      }.`
    : '';

  let summary = `${sortContext}Found ${hotels.length} verified ${hotels.length === 1 ? 'property' : 'properties'} in ${extracted.destination} (${extracted.checkIn} to ${extracted.checkOut}). Top match: ${top.hotelName} at ${topPrice}.${offerDetails}`;

  if (nearbyPlaces.length > 0) {
    summary += `\nNearby verified places: ${nearbyPlaces
      .slice(0, 3)
      .map((p) => `${p.name} (${p.distanceMetres ?? '?'} m)`)
      .join(', ')}.`;
  }

  return summary;
}
