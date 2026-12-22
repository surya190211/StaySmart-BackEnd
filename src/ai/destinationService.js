import { ALL_SUPPORTED_DESTINATIONS } from '../config/indiaConfig.js';
import { getActiveMapsProvider } from '../providers/maps/mapsProviderFactory.js';

/**
 * Verified destination lookup and Maps/Places retrieval (never invents places or landmarks).
 */
export async function getDestinationContext(destinationQuery, { radius = 1500, category = 'all' } = {}) {
  const maps = getActiveMapsProvider();
  const cleanDest = String(destinationQuery || '').trim();

  if (!cleanDest) {
    return {
      destination: null,
      coordinates: null,
      places: [],
      mapsError: null,
      supportedDestinations: ALL_SUPPORTED_DESTINATIONS.slice(0, 8),
    };
  }

  const coordinates = await maps.geocodeDestination(cleanDest).catch(() => null);
  let places = [];
  let mapsError = null;

  if (coordinates) {
    try {
      places = await maps.getNearbyPlaces({
        latitude: coordinates.latitude,
        longitude: coordinates.longitude,
        radius,
        category,
      });
    } catch (err) {
      mapsError = {
        code: err.code || 'MAPS_PROVIDER_NOT_CONFIGURED',
        message: err.message,
      };
    }
  }

  return {
    destination: cleanDest,
    coordinates,
    places,
    mapsError,
    supportedDestinations: ALL_SUPPORTED_DESTINATIONS.filter((d) =>
      d.label.toLowerCase().includes(cleanDest.split(',')[0].trim().toLowerCase())
    ),
  };
}
