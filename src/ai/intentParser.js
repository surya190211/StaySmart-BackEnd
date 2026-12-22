import { ALL_SUPPORTED_DESTINATIONS } from '../config/indiaConfig.js';
import { addDaysISO, getDefaultTravelDates, getTodayIST, isValidCalendarDate } from '../utils/dates.js';

const WORD_NUMBERS = {
  one: 1,
  a: 1,
  single: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseCountToken(raw) {
  if (!raw) return null;
  const cleaned = String(raw).trim().toLowerCase();
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  return WORD_NUMBERS[cleaned] || null;
}

/**
 * Extracts structured travel requirements deterministically from natural language,
 * carrying forward conversation state for follow-up refinements and property Q&A.
 */
export function parseTravelIntent(message = '', priorState = {}) {
  const text = String(message || '').trim();
  const lower = text.toLowerCase();
  const defaults = getDefaultTravelDates();

  // 1. Destination (carry forward when user sends follow-ups like "Make it cheaper")
  const matchedDest = ALL_SUPPORTED_DESTINATIONS.find((d) =>
    lower.includes(d.city.toLowerCase())
  );
  const destination = matchedDest ? matchedDest.label : priorState.destination || '';

  // 2. Check-in / Check-out / Nights
  const explicitIsoMatches = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/g) || [];
  let checkIn = priorState.checkIn || defaults.checkIn;
  let checkOut = priorState.checkOut || defaults.checkOut;

  let nights = priorState.nights || 3;
  const numNightsMatch = lower.match(/\b(\d+|one|two|three|four|five|six|seven|ten)\s+nights?\b/);
  if (numNightsMatch) {
    const parsedN = parseCountToken(numNightsMatch[1]);
    if (parsedN) {
      nights = Math.max(1, Math.min(30, parsedN));
    }
  }

  const today = getTodayIST();
  if (explicitIsoMatches.length >= 2 && isValidCalendarDate(explicitIsoMatches[0]) && isValidCalendarDate(explicitIsoMatches[1])) {
    checkIn = explicitIsoMatches[0];
    checkOut = explicitIsoMatches[1];
  } else if (explicitIsoMatches.length === 1 && isValidCalendarDate(explicitIsoMatches[0])) {
    checkIn = explicitIsoMatches[0];
    checkOut = addDaysISO(checkIn, nights);
  } else if (/\btomorrow\b/.test(lower)) {
    checkIn = addDaysISO(today, 1);
    checkOut = addDaysISO(checkIn, nights);
  } else if (/\btonight\b|\btoday\b/.test(lower)) {
    checkIn = today;
    checkOut = addDaysISO(today, nights);
  } else if (numNightsMatch) {
    checkOut = addDaysISO(checkIn, nights);
  }

  // 3. Occupancy: Adults, Children, Child Ages, Rooms
  let adults = priorState.adults ?? null;
  let children = priorState.children ?? 0;
  let childrenAges = Array.isArray(priorState.childrenAges) ? [...priorState.childrenAges] : [];
  let rooms = priorState.rooms ?? null;

  const friendsMatch = lower.match(/\b(?:with\s+)?(\d+|one|two|three|four|five|six|seven|eight)\s+friends?\b/);
  if (friendsMatch) {
    const extraFriends = parseCountToken(friendsMatch[1]) || 0;
    adults = Math.min(16, 1 + extraFriends);
    if (!rooms) rooms = Math.max(1, Math.ceil(adults / 2));
  }

  const adultsMatch = lower.match(/\b(\d+|one|two|three|four|five|six|seven|eight)\s+(?:adults?|guests?|people|persons?)\b/);
  if (adultsMatch) {
    const aCount = parseCountToken(adultsMatch[1]);
    if (aCount) adults = Math.min(16, aCount);
  }

  const childrenMatch = lower.match(/\b(\d+|one|two|three|four)\s+(?:child|children|kids?)\b/);
  if (childrenMatch) {
    const cCount = parseCountToken(childrenMatch[1]);
    if (cCount !== null) children = Math.min(8, cCount);
  } else if (/\bfamily\b|\bfamily-friendly\b/.test(lower) && adults === null) {
    adults = 2;
    children = children || 2;
  }

  const agesMatches = [...lower.matchAll(/\baged?\s+(\d{1,2})\b/g)];
  if (agesMatches.length > 0) {
    childrenAges = agesMatches.map((m) => Math.max(0, Math.min(17, Number(m[1])))).slice(0, 8);
    if (children === 0) children = childrenAges.length;
  }
  while (childrenAges.length < children) {
    childrenAges.push(8);
  }

  const roomsMatch = lower.match(/\b(\d+|one|two|three|four|five)\s+rooms?\b/);
  if (roomsMatch) {
    const rCount = parseCountToken(roomsMatch[1]);
    if (rCount) rooms = Math.min(8, rCount);
  }

  if (adults === null) adults = 2;
  if (rooms === null) rooms = Math.max(1, Math.ceil(adults / 2) > 1 ? Math.ceil(adults / 2) : 1);
  const guests = adults + children;

  // 4. Budget & Currency (including "make it cheaper" / "any budget")
  let currency = priorState.currency || 'INR';
  if (/\busd\b|\$/i.test(text)) currency = 'USD';
  else if (/\beur\b|€/i.test(text)) currency = 'EUR';
  else if (/\binr\b|₹|\brs\.?/i.test(text)) currency = 'INR';

  let maxNightlyBudgetInr = priorState.maxNightlyBudgetInr ?? null;
  let maxTotalBudgetInr = priorState.maxTotalBudgetInr ?? null;
  let budget = priorState.budget ?? null;

  if (/\bany\s+budget\b|\bno\s+budget\s+limit\b/.test(lower)) {
    maxNightlyBudgetInr = null;
    maxTotalBudgetInr = null;
    budget = null;
  } else {
    const budgetMatch =
      text.match(/(?:under|below|max|maximum|within|around|less\s+than|up\s*to)\s*[₹$€]?\s*(?:rs\.?|inr|usd|eur)?\s*([\d,]+)/i) ||
      text.match(/[₹]\s*([\d,]+)/);
    if (budgetMatch) {
      const rawAmount = Number(budgetMatch[1].replace(/,/g, ''));
      if (Number.isFinite(rawAmount) && rawAmount > 0) {
        budget = rawAmount;
        const isPerNight = /per\s*night|\/night|nightly|a\s*night/.test(lower);
        if (isPerNight || !numNightsMatch) {
          maxNightlyBudgetInr = rawAmount;
          maxTotalBudgetInr = rawAmount * nights;
        } else {
          maxTotalBudgetInr = rawAmount;
          maxNightlyBudgetInr = Math.round(rawAmount / nights);
        }
      }
    } else if (/\bcheaper\b|\blower\s+price\b|\blower\s+budget\b|\bmore\s+affordable\b/.test(lower)) {
      if (typeof priorState.maxNightlyBudgetInr === 'number' && priorState.maxNightlyBudgetInr > 1500) {
        maxNightlyBudgetInr = Math.max(1200, Math.round(priorState.maxNightlyBudgetInr * 0.8));
        budget = maxNightlyBudgetInr;
      }
    } else if (/\bbudget\b|\bcheap(?:est)?\b|\baffordable\b/.test(lower) && !maxNightlyBudgetInr) {
      maxNightlyBudgetInr = 4500;
      budget = 4500;
    }
  }

  // 5. Property Type & Stay Type
  let propertyType = priorState.propertyType || null;
  let stayType = priorState.stayType || 'All Stays';
  if (/\bany\s+stay|\ball\s+stays\b/.test(lower)) {
    propertyType = null;
    stayType = 'All Stays';
  } else if (/\bhostel|dorm|dormitory|backpack/.test(lower)) {
    propertyType = 'hostel';
    stayType = 'Hostels';
  } else if (/\bresort\b/.test(lower)) {
    propertyType = 'resort';
    stayType = 'Resorts';
  } else if (/\bapartment|aparthotel|studio\b/.test(lower)) {
    propertyType = 'apartment';
    stayType = 'Apartments';
  } else if (/\bguesthouse|b&b|homestay\b/.test(lower)) {
    propertyType = 'guesthouse';
    stayType = 'Guesthouses';
  } else if (/\bhotel\b/.test(lower) && !/\bthis\s+hotel\b|\bthese\s+(?:two|three)?\s*hotels?\b/.test(lower)) {
    propertyType = 'hotel';
    stayType = 'Hotels';
  }

  // 6. Distinguish Property Q&A questions from strict search filters
  const isPolicyQuestion =
    /^(?:does|is|do|are|what|can)\b.*\b(?:free\s*cancel|refundable|cancellation|breakfast|check-?in|check-?out)\b/i.test(
      lower
    );
  const isAmenityQuestion =
    /^(?:does|do|what|which|are)\b.*\b(?:pool|swimming|spa|gym|fitness|parking|wi-?fi|amenities|facilities)\b/i.test(
      lower
    );

  // Explicit amenity filter extraction (only constrain filters when searching/filtering, not inspecting a property in Q&A)
  const preferredFacilities = new Set(priorState.preferredFacilities || []);
  const queriedAmenities = [];
  if (/\bpool|swimming\b/.test(lower)) queriedAmenities.push('pool');
  if (/\bbreakfast\b/.test(lower)) queriedAmenities.push('breakfast');
  if (/\bwi-?fi|internet\b/.test(lower)) queriedAmenities.push('wifi');
  if (/\bparking\b/.test(lower)) queriedAmenities.push('parking');
  if (/\bgym|fitness\b/.test(lower)) queriedAmenities.push('gym');
  if (/\bspa\b/.test(lower)) queriedAmenities.push('spa');

  if (!isAmenityQuestion) {
    for (const a of queriedAmenities) preferredFacilities.add(a);
  }

  let mealPlan = priorState.mealPlan || 'all';
  if (!isPolicyQuestion) {
    if (/\ball\s*inclusive\b/.test(lower)) mealPlan = 'AI';
    else if (/\bfull\s*board\b/.test(lower)) mealPlan = 'FB';
    else if (/\bhalf\s*board\b/.test(lower)) mealPlan = 'HB';
    else if (/\bbreakfast\b/.test(lower)) mealPlan = 'BB';
  }

  let cancellationPolicy = priorState.cancellationPolicy || 'all';
  if (!isPolicyQuestion && /free\s*cancel|refundable|flexible/.test(lower)) {
    cancellationPolicy = 'free_cancellation';
    preferredFacilities.add('free_cancellation');
  }

  let minGuestRating = priorState.minGuestRating ?? 0;
  if (/good\s+guest\s+rating|highly\s+rated|top\s+rated\s+by\s+guests/.test(lower)) {
    minGuestRating = 8;
  } else {
    const grMatch = lower.match(/guest\s*rating\s*(?:above|over|>=?|of)?\s*(\d+(?:\.\d+)?)/);
    if (grMatch) minGuestRating = Math.min(10, Number(grMatch[1]));
  }

  let minStarRating = priorState.minStarRating ?? 0;
  if (/\bluxury\b|5[\s-]*star/.test(lower)) {
    minStarRating = Math.max(minStarRating, 4);
  }
  const starMatch = lower.match(/(\d)[\s-]*star/);
  if (starMatch) minStarRating = Math.min(5, Number(starMatch[1]));

  // 7. Landmark / Proximity (preserve across follow-ups)
  let landmark = priorState.landmark || '';
  if (/\bcloser\b.*\bcent(?:er|re)\b|\bcentral\b|\bcity\s+cent(?:er|re)\b/.test(lower)) {
    landmark = 'city center';
  } else if (/\bnear\s+(?:the\s+)?airport\b/.test(lower)) {
    landmark = 'airport';
  } else if (/\bnear\s+(?:the\s+)?beach\b|\bbeachfront\b/.test(lower)) {
    landmark = 'beach';
  } else {
    const landmarkMatch = text.match(
      /\bnear\s+(?:the\s+)?([A-Za-z0-9\s'-]{3,40}?)(?:\s+in\b|\s+under\b|\s+with\b|\s+for\b|$)/i
    );
    const candidate = landmarkMatch ? landmarkMatch[1].trim() : '';
    if (candidate && (!matchedDest || candidate.toLowerCase() !== matchedDest.city.toLowerCase())) {
      landmark = candidate;
    }
  }

  // 8. Comparison count & Focused Intent
  let compareCount = null;
  const cmpMatch = lower.match(
    /\b(?:compare|difference\s+between)\s+(?:the\s+|these\s+)?(?:top|best\s+)?(\d+|two|three|four|five)\b/
  );
  if (cmpMatch) {
    compareCount = Math.min(5, parseCountToken(cmpMatch[1]) || 3);
  } else if (/\bcompare\b.*\bthree\b|\bthree\s+best\b/.test(lower)) {
    compareCount = 3;
  } else if (/\bcompare\b|\bdifference\s+between\b|\bversus\b|\bvs\.?\b/.test(lower)) {
    compareCount = /\btwo\b/.test(lower) ? 2 : 3;
  }

  let intent = 'recommended';
  let sortBy = priorState.sortBy || 'recommended';
  if (isPolicyQuestion) {
    intent = 'policy_question';
  } else if (isAmenityQuestion) {
    intent = 'amenity_question';
  } else if (compareCount) {
    intent = 'compare';
    sortBy = 'recommended';
  } else if (/cheaper|cheapest|lowest\s*price|lower\s+budget|most\s*affordable/.test(lower)) {
    intent = 'cheapest';
    sortBy = 'price_asc';
  } else if (/value\s*for\s*money|best\s*value/.test(lower)) {
    intent = 'best_value';
    sortBy = 'best_value';
  } else if (cancellationPolicy === 'free_cancellation' && !maxNightlyBudgetInr) {
    intent = 'free_cancellation';
    sortBy = 'best_value';
  } else if (/\bcloser\b|\bclose\s+to\b|\bnear\b|\bcentral\b/.test(lower) || (landmark && !matchedDest)) {
    intent = 'near_landmark';
    sortBy = 'distance_asc';
  } else if (/\bluxury\b/.test(lower) || minStarRating >= 4) {
    intent = 'luxury';
    sortBy = 'star_rating_desc';
  } else if (/\bfamily\b|\bfamily-friendly\b/.test(lower)) {
    intent = 'family';
    sortBy = 'recommended';
  }

  return {
    destination,
    landmark,
    checkIn,
    checkOut,
    nights,
    adults,
    children,
    childrenAges,
    guests,
    rooms,
    budget,
    maxNightlyBudgetInr,
    maxTotalBudgetInr,
    currency,
    propertyType,
    stayType,
    preferredFacilities: Array.from(preferredFacilities),
    amenities: Array.from(preferredFacilities),
    queriedAmenities,
    mealPlan,
    minGuestRating,
    minStarRating,
    cancellationPolicy,
    compareCount,
    intent,
    sortBy,
    selectedHotelIds: Array.isArray(priorState.selectedHotelIds) ? priorState.selectedHotelIds : [],
  };
}
