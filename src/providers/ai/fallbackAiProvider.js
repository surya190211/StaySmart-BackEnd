import { AIProviderInterface } from './aiProviderInterface.js';
import { ALL_SUPPORTED_DESTINATIONS } from '../../config/indiaConfig.js';
import { formatINR } from '../../utils/currency.js';

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  ten: 10,
};

export class FallbackAiProvider extends AIProviderInterface {
  constructor() {
    super('deterministic-preference-parser');
  }

  async parseNaturalLanguageSearch(query) {
    const text = String(query || '').trim();
    const lower = text.toLowerCase();

    const matchedDest = ALL_SUPPORTED_DESTINATIONS.find((d) =>
      lower.includes(d.city.toLowerCase())
    );
    const destination = matchedDest ? matchedDest.label : '';

    let nights = null;
    const digitNights = lower.match(/(\d+)\s+nights?/);
    if (digitNights) {
      nights = Math.max(1, Math.min(30, Number(digitNights[1])));
    } else {
      for (const [word, val] of Object.entries(WORD_NUMBERS)) {
        if (new RegExp(`\\b${word}\\s+nights?\\b`).test(lower)) {
          nights = val;
          break;
        }
      }
    }

    let rawBudget = null;
    const budgetMatch = text.match(/(?:under|below|max|maximum|within|around|₹|rs\.?|inr)\s*[₹]?\s*([\d,]+)/i);
    if (budgetMatch) {
      rawBudget = Number(budgetMatch[1].replace(/,/g, ''));
    }

    const isPerNight = /per\s*night|\/night|nightly|a\s*night/.test(lower);
    let maxNightlyBudgetInr = null;
    let maxTotalBudgetInr = null;

    if (rawBudget) {
      if (isPerNight || !nights) {
        maxNightlyBudgetInr = rawBudget;
        if (nights) maxTotalBudgetInr = rawBudget * nights;
      } else {
        maxTotalBudgetInr = rawBudget;
        maxNightlyBudgetInr = Math.round(rawBudget / nights);
      }
    }

    const amenities = [];
    if (/pool|swimming/.test(lower)) amenities.push('pool');
    if (/breakfast/.test(lower)) amenities.push('breakfast');
    if (/wi-?fi|internet/.test(lower)) amenities.push('wifi');
    if (/free\s*cancel|refundable/.test(lower)) amenities.push('free_cancellation');
    if (/family|kids|children/.test(lower)) amenities.push('family_friendly');
    if (/peaceful|quiet|calm|serene/.test(lower)) amenities.push('peaceful');

    const landmarkMatch = text.match(
      /\bnear\s+(?:the\s+)?([A-Za-z0-9\s'-]{3,40}?)(?:\s+in\b|\s+under\b|\s+with\b|\s+for\b|$)/i
    );
    const candidateLandmark = landmarkMatch ? landmarkMatch[1].trim() : '';
    const landmark =
      candidateLandmark &&
      (!matchedDest || candidateLandmark.toLowerCase() !== matchedDest.city.toLowerCase())
        ? candidateLandmark
        : '';

    let intent = 'recommended';
    let sortBy = 'recommended';
    if (/cheapest|lowest\s*price|most\s*affordable/.test(lower)) {
      intent = 'cheapest';
      sortBy = 'price_asc';
    } else if (/value\s*for\s*money|best\s*value/.test(lower)) {
      intent = 'best_value';
      sortBy = 'best_value';
    } else if (/free\s*cancel|refundable/.test(lower)) {
      intent = 'free_cancellation';
      sortBy = 'best_value';
    } else if (landmark || /\bclose\s+to\b|\bnear\b/.test(lower)) {
      intent = 'near_landmark';
      sortBy = 'distance_asc';
    } else if (/family|kids|children/.test(lower)) {
      intent = 'family';
      sortBy = 'rating_desc';
    }

    const stayType = /\bhostel|dorm|dormitory|backpack/.test(lower) ? 'Hostels' : 'All Stays';
    const cancellationPolicy = /free\s*cancel|refundable/.test(lower)
      ? 'free_cancellation'
      : 'all';

    return {
      parsedParams: {
        destination,
        landmark,
        intent,
        sortBy,
        stayType,
        cancellationPolicy,
        nights: nights || 4,
        maxNightlyBudgetInr,
        maxTotalBudgetInr,
        amenities,
        guests: /family|kids|children/.test(lower) ? 4 : 2,
        rooms: 1,
      },
      providerUsed: this.name,
      isFallback: true,
      explanation: 'Structured search criteria extracted deterministically from your prompt.',
    };
  }

  async rankAndExplainHotels(prompt, verifiedHotels = []) {
    if (!Array.isArray(verifiedHotels) || verifiedHotels.length === 0) {
      return {
        recommendations: [],
        providerUsed: this.name,
        isFallback: true,
        notice: 'No verified hotel records were returned by authorized providers; zero recommendations generated.',
      };
    }

    const { parsedParams } = await this.parseNaturalLanguageSearch(prompt);
    const ranked = [...verifiedHotels].sort((a, b) => {
      if (parsedParams.sortBy === 'price_asc') {
        return (a.lowestTotalInr ?? Infinity) - (b.lowestTotalInr ?? Infinity);
      }
      if (parsedParams.sortBy === 'best_value') {
        return (b.valueScore ?? 0) - (a.valueScore ?? 0);
      }
      if (parsedParams.sortBy === 'distance_asc') {
        return (a.distanceFromCenterMetres ?? Infinity) - (b.distanceFromCenterMetres ?? Infinity);
      }
      if (parsedParams.sortBy === 'rating_desc') {
        return (b.guestRating ?? b.starRating ?? 0) - (a.guestRating ?? a.starRating ?? 0);
      }
      return (b.comparisonScore ?? 0) - (a.comparisonScore ?? 0);
    });

    const recommendations = ranked.slice(0, 5).map((hotel) => {
      const lowestOffer = hotel.offers?.[0];
      const reasons = [
        `${hotel.propertyTypeLabel || 'Property'} from ${
          hotel.sources?.map((s) => s.providerName).join(', ') || hotel.providerId
        }.`,
      ];

      if (lowestOffer) {
        const priceLabel =
          lowestOffer.normalizedTotalInr !== null && lowestOffer.normalizedTotalInr !== undefined
            ? `${formatINR(lowestOffer.normalizedTotalInr)} total (${formatINR(hotel.lowestNightlyInr)}/night)`
            : `${lowestOffer.totalPrice} ${lowestOffer.currency} total`;
        reasons.push(
          `Verified ${lowestOffer.checkIn} to ${lowestOffer.checkOut}: ${priceLabel} · ${lowestOffer.roomType} (${lowestOffer.boardType}) · ${lowestOffer.cancellationPolicy}.`
        );
      }
      if (typeof hotel.distanceFromCenterKm === 'number') {
        reasons.push(`${hotel.distanceFromCenterKm} km from searched center.`);
      }
      if (typeof hotel.rating === 'number') {
        reasons.push(`Rating ${hotel.rating} (${hotel.ratingSource || 'Provider rating'}).`);
      }

      return {
        hotelId: hotel.internalHotelId,
        providerId: hotel.providerId,
        providerHotelId: hotel.providerHotelId,
        hotelName: hotel.hotelName,
        propertyTypeLabel: hotel.propertyTypeLabel || 'Hotel',
        city: hotel.city,
        country: hotel.country,
        lowestTotalInr: hotel.lowestTotalInr ?? null,
        lowestNightlyInr: hotel.lowestNightlyInr ?? null,
        lowestOriginalPrice: lowestOffer?.totalPrice ?? null,
        lowestOriginalCurrency: lowestOffer?.currency ?? 'INR',
        distanceFromCenterKm: hotel.distanceFromCenterKm ?? null,
        hasFreeCancellation: Boolean(hotel.hasFreeCancellation),
        rating: hotel.rating ?? null,
        ratingSource: hotel.ratingSource || null,
        comparisonScore: hotel.comparisonScore ?? null,
        matchedAmenities: (parsedParams.amenities || []).filter((am) =>
          (hotel.amenities || []).some((ha) => String(ha).toLowerCase().includes(am.replace('_', ' ')))
        ),
        reasoning: reasons.join(' '),
      };
    });

    return {
      recommendations,
      intent: parsedParams.intent,
      providerUsed: this.name,
      isFallback: true,
      notice: 'Ranked strictly from verified provider inventory using factual pricing, distance, cancellation, and rating metrics.',
    };
  }

  async answerTravelQuestion({ message, destination, hotels = [], nearbyPlaces = [] }) {
    if (hotels.length === 0 && nearbyPlaces.length === 0) {
      return {
        reply:
          'No verified hotel inventory or Google Places records were returned for this query. StaySmart does not invent hotels, prices, or nearby locations when provider data is unavailable.',
        referencedHotelIds: [],
        providerUsed: this.name,
        isFallback: true,
      };
    }

    const lines = [];
    if (hotels.length > 0) {
      const top = hotels[0];
      const topPrice =
        top.lowestTotalInr !== null && top.lowestTotalInr !== undefined
          ? formatINR(top.lowestTotalInr)
          : `${top.lowestOriginalPrice} ${top.lowestOriginalCurrency}`;
      lines.push(
        `Verified ${top.propertyTypeLabel || 'property'} in ${destination || top.city}: ${top.hotelName} (ID: ${top.internalHotelId}, provider: ${top.providerId}), lowest verified total ${topPrice}${
          typeof top.distanceFromCenterKm === 'number' ? `, ${top.distanceFromCenterKm} km from searched center` : ''
        }.`
      );
    }
    if (nearbyPlaces.length > 0) {
      lines.push(
        `Verified nearby places from Google Places: ${nearbyPlaces
          .slice(0, 4)
          .map((p) => `${p.name} (${p.distanceMetres ?? '?'} m)`)
          .join(', ')}.`
      );
    }

    return {
      reply: lines.join('\n\n'),
      referencedHotelIds: hotels.slice(0, 3).map((h) => h.internalHotelId),
      providerUsed: this.name,
      isFallback: true,
    };
  }
}
