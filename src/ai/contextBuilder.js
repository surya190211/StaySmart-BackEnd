import { searchVerifiedHotels } from '../providers/hotels/hotelProviderFactory.js';
import { getActiveMapsProvider } from '../providers/maps/mapsProviderFactory.js';
import { enrichAndFilterVerifiedHotels } from '../services/comparisonEngine.js';
import { refreshExchangeRates } from '../utils/currency.js';

/**
 * Retrieves real verified hotel inventory, FX conversion, and location context for AI workflows.
 */
export async function buildVerifiedInventoryContext(extracted = {}, { customAdapters = null } = {}) {
  if (!extracted.destination) {
    return {
      hotels: [],
      coordinates: null,
      nearbyPlaces: [],
      providerError: null,
      providersQueried: [],
    };
  }

  await refreshExchangeRates().catch(() => {});

  const maps = getActiveMapsProvider();
  const anchorQuery =
    extracted.landmark && !['beach', 'airport'].includes(extracted.landmark)
      ? `${extracted.landmark}, ${extracted.destination}`
      : extracted.destination;

  const coordinates = await maps.geocodeDestination(anchorQuery).catch(() =>
    maps.geocodeDestination(extracted.destination).catch(() => null)
  );

  let rawHotels = [];
  let providersQueried = [];
  let providerError = null;

  try {
    const searchRes = await searchVerifiedHotels(
      {
        destination: extracted.destination,
        checkIn: extracted.checkIn,
        checkOut: extracted.checkOut,
        guests: extracted.guests || 2,
        adults: extracted.adults || 2,
        children: extracted.children || 0,
        childrenAges: extracted.childrenAges || [],
        rooms: extracted.rooms || 1,
        coordinates,
      },
      customAdapters
    );
    rawHotels = searchRes.hotels || [];
    providersQueried = searchRes.providersQueried || [];
  } catch (err) {
    providerError = {
      code: err.code || 'PROVIDER_UNAVAILABLE',
      message: err.message,
      providerId: err.providerId || 'none',
      statusCode: err.statusCode || 503,
      retryable: Boolean(err.retryable),
      lastErrorCode: err.lastErrorCode || null,
    };
    return {
      hotels: [],
      coordinates,
      nearbyPlaces: [],
      providerError,
      providersQueried,
    };
  }

  const comparison = enrichAndFilterVerifiedHotels(rawHotels, {
    checkIn: extracted.checkIn,
    checkOut: extracted.checkOut,
    coordinates,
    stayType: extracted.stayType || 'All Stays',
    propertyTypes: extracted.propertyType ? [extracted.propertyType] : undefined,
    maxBudget: extracted.maxNightlyBudgetInr || undefined,
    mealPlan: extracted.mealPlan || 'all',
    cancellationPolicy: extracted.cancellationPolicy || 'all',
    minGuestRating: extracted.minGuestRating || 0,
    minStarRating: extracted.minStarRating || 0,
    amenities: extracted.amenities || [],
    sortBy: extracted.sortBy || 'recommended',
    limit: 20,
  });

  let nearbyPlaces = [];
  if (coordinates) {
    nearbyPlaces = await maps
      .getNearbyPlaces({
        latitude: coordinates.latitude,
        longitude: coordinates.longitude,
        radius: 1500,
        category: 'all',
      })
      .catch(() => []);
  }

  return {
    hotels: comparison.hotels,
    nights: comparison.nights,
    summary: comparison.summary,
    coordinates,
    nearbyPlaces,
    providerError,
    providersQueried,
  };
}
