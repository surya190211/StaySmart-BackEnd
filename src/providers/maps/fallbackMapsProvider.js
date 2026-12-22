import { MapsProviderInterface } from './mapsProviderInterface.js';
import { ALL_SUPPORTED_DESTINATIONS } from '../../config/indiaConfig.js';
import { ProviderError } from '../hotels/providerError.js';

export class FallbackMapsProvider extends MapsProviderInterface {
  constructor() {
    super('city-coordinates-registry');
  }

  async autocompleteDestinations(query = '') {
    const q = query.trim().toLowerCase();
    const matches = q
      ? ALL_SUPPORTED_DESTINATIONS.filter((d) =>
          `${d.city} ${d.state} ${d.country} ${d.label}`.toLowerCase().includes(q)
        )
      : ALL_SUPPORTED_DESTINATIONS;

    return matches.slice(0, 10).map((d) => ({
      label: d.label,
      city: d.city,
      state: d.state,
      country: d.country,
      latitude: d.lat,
      longitude: d.lng,
    }));
  }

  async geocodeDestination(place = '') {
    const q = place.trim().toLowerCase();
    const found = ALL_SUPPORTED_DESTINATIONS.find(
      (d) =>
        d.label.toLowerCase().includes(q) ||
        d.city.toLowerCase() === q ||
        q.includes(d.city.toLowerCase())
    );
    if (!found) return null;
    return {
      formattedAddress: found.label,
      latitude: found.lat,
      longitude: found.lng,
    };
  }

  // Strictly never invent nearby restaurants, attractions, or businesses when GOOGLE_MAPS_API_KEY is missing.
  async getNearbyPlaces() {
    throw new ProviderError(
      'Google Maps / Places API key (GOOGLE_MAPS_API_KEY) is not configured. Verified nearby places cannot be retrieved.',
      {
        statusCode: 503,
        code: 'MAPS_PROVIDER_NOT_CONFIGURED',
        providerId: 'google_maps',
      }
    );
  }
}
