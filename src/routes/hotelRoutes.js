import { Router } from 'express';
import {
  hotelDetailQuerySchema,
  hotelSearchSchema,
  revalidateOfferSchema,
} from '../utils/validation.js';
import {
  getCachedVerifiedHotel,
  refreshVerifiedHotelOffers,
  revalidateProviderOffer,
  searchVerifiedHotels,
} from '../providers/hotels/hotelProviderFactory.js';
import { getActiveMapsProvider, getFallbackMapsProvider } from '../providers/maps/mapsProviderFactory.js';
import { enrichAndFilterVerifiedHotels } from '../services/comparisonEngine.js';
import { ALL_SUPPORTED_DESTINATIONS } from '../config/indiaConfig.js';
import { optionalAuth } from '../middleware/authMiddleware.js';
import { store } from '../db/store.js';
import { refreshExchangeRates } from '../utils/currency.js';
import { getDefaultTravelDates } from '../utils/dates.js';

const router = Router();

function parseCsvArray(val) {
  if (!val) return undefined;
  if (Array.isArray(val)) return val;
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

router.get('/destinations', async (_req, res) => {
  return res.json({
    defaultCountry: 'India',
    defaultCurrency: 'INR',
    destinations: ALL_SUPPORTED_DESTINATIONS,
  });
});

async function executeVerifiedSearch(parsed) {
  await refreshExchangeRates().catch(() => {});
  let coordinates = null;
  try {
    const maps = getActiveMapsProvider();
    coordinates = await maps.geocodeDestination(parsed.destination);
  } catch {
    coordinates = await getFallbackMapsProvider().geocodeDestination(parsed.destination);
  }

  const rawResult = await searchVerifiedHotels({
    ...parsed,
    coordinates,
  });

  const comparison = enrichAndFilterVerifiedHotels(rawResult.hotels, {
    ...parsed,
    coordinates,
  });

  return {
    ...comparison,
    searchCenter: coordinates || null,
    providersQueried: rawResult.providersQueried,
    capabilities: rawResult.capabilities,
    providerErrors: rawResult.providerErrors,
    fromSearchCache: Boolean(rawResult.fromSearchCache),
    retrievedAt: rawResult.retrievedAt || rawResult.cachedAt || new Date().toISOString(),
    currency: 'INR',
    isLiveProviderData: true,
  };
}

router.get('/', async (req, res, next) => {
  try {
    if (!req.query.destination) {
      return res.json({
        hotels: [],
        pagination: { total: 0, page: 1, limit: 20, totalPages: 1 },
        currency: 'INR',
        message: 'Enter a destination, check-in date, check-out date, and occupancy to search verified hotels.',
      });
    }

    const defaults = getDefaultTravelDates();
    const parsed = hotelSearchSchema.parse({
      destination: req.query.destination,
      checkIn: req.query.checkIn || defaults.checkIn,
      checkOut: req.query.checkOut || defaults.checkOut,
      guests: req.query.guests,
      adults: req.query.adults,
      children: req.query.children,
      rooms: req.query.rooms,
      stayType: req.query.stayType,
      budgets: parseCsvArray(req.query.budgets),
      minBudget: req.query.minBudget,
      maxBudget: req.query.maxBudget,
      propertyTypes: parseCsvArray(req.query.propertyTypes),
      roomCategory: req.query.roomCategory,
      roomTypeQuery: req.query.roomTypeQuery,
      cancellationPolicy: req.query.cancellationPolicy,
      mealPlan: req.query.mealPlan,
      maxDistanceKm: req.query.maxDistanceKm,
      minRating: req.query.minRating,
      minStarRating: req.query.minStarRating,
      minGuestRating: req.query.minGuestRating,
      amenities: parseCsvArray(req.query.amenities),
      sortBy: req.query.sortBy,
      page: req.query.page,
      limit: req.query.limit,
    });

    const result = await executeVerifiedSearch(parsed);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/search', optionalAuth, async (req, res, next) => {
  try {
    const parsed = hotelSearchSchema.parse(req.body);
    const result = await executeVerifiedSearch(parsed);

    await store
      .recordSearchHistory({
        userId: req.user?.id || null,
        searchSessionId: parsed.searchSessionId || null,
        destination: parsed.destination,
        checkInDate: parsed.checkIn,
        checkOutDate: parsed.checkOut,
        guests: parsed.guests || ((parsed.adults || 2) + (parsed.children || 0)),
        rooms: parsed.rooms,
        stayType: parsed.stayType,
        offersDisplayed: result.summary?.totalOffersDisplayed || 0,
        eligibleOffers: result.summary?.eligibleOffersCount || 0,
      })
      .catch(() => {});

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    await refreshExchangeRates().catch(() => {});
    const parsedQuery = hotelDetailQuerySchema.parse({
      checkIn: req.query.checkIn,
      checkOut: req.query.checkOut,
      guests: req.query.guests,
      adults: req.query.adults,
      children: req.query.children,
      rooms: req.query.rooms,
    });
    const criteria = {
      checkIn: parsedQuery.checkIn,
      checkOut: parsedQuery.checkOut,
      guests: parsedQuery.guests || (parsedQuery.adults || 2) + (parsedQuery.children || 0),
      adults: parsedQuery.adults || parsedQuery.guests || 2,
      children: parsedQuery.children || 0,
      rooms: parsedQuery.rooms,
    };

    const refreshed = await refreshVerifiedHotelOffers(req.params.id, criteria);
    const hotel = refreshed || getCachedVerifiedHotel(req.params.id);

    if (!hotel) {
      return res.status(404).json({
        error: 'Verified hotel record not found for this identifier.',
        code: 'HOTEL_NOT_FOUND',
      });
    }

    const enriched = enrichAndFilterVerifiedHotels([hotel], criteria).hotels[0];
    return res.json({
      hotel: enriched,
      isLiveAvailability: Boolean(enriched?.isLiveAvailability),
      providerErrors: refreshed?.providerErrors || [],
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/prices', async (req, res, next) => {
  try {
    await refreshExchangeRates().catch(() => {});
    const parsedQuery = hotelDetailQuerySchema.parse({
      checkIn: req.query.checkIn,
      checkOut: req.query.checkOut,
      guests: req.query.guests,
      adults: req.query.adults,
      children: req.query.children,
      rooms: req.query.rooms,
    });
    const criteria = {
      checkIn: parsedQuery.checkIn,
      checkOut: parsedQuery.checkOut,
      guests: parsedQuery.guests || (parsedQuery.adults || 2) + (parsedQuery.children || 0),
      adults: parsedQuery.adults || parsedQuery.guests || 2,
      children: parsedQuery.children || 0,
      rooms: parsedQuery.rooms,
    };

    const refreshed = await refreshVerifiedHotelOffers(req.params.id, criteria);
    if (!refreshed) {
      return res.status(404).json({
        error: 'Verified pricing records not found for this hotel.',
        code: 'HOTEL_NOT_FOUND',
      });
    }

    const enriched = enrichAndFilterVerifiedHotels([refreshed], criteria).hotels[0];
    return res.json({
      hotelId: enriched.internalHotelId,
      currency: 'INR',
      nights: enriched.nights,
      isLiveAvailability: Boolean(enriched.isLiveAvailability),
      offers: enriched.offers,
      historicalOffers: enriched.historicalOffers || [],
      providerErrors: refreshed.providerErrors || [],
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/revalidate', async (req, res, next) => {
  try {
    await refreshExchangeRates().catch(() => {});
    const { providerId, offerId, previousTotalInr, previousTotalPrice } = revalidateOfferSchema.parse(req.body || {});

    const freshOffer = await revalidateProviderOffer(providerId, offerId, {
      previousTotalInr,
      previousTotalPrice,
    });

    return res.json({
      offer: freshOffer,
      priceChanged: Boolean(freshOffer.priceChanged),
      previousTotalInr: previousTotalInr ?? null,
      previousTotalPrice: previousTotalPrice ?? null,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
