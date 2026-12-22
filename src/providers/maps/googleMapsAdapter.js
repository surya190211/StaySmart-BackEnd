import axios from 'axios';
import { MapsProviderInterface } from './mapsProviderInterface.js';
import { env } from '../../config/env.js';
import { calculateDistanceMetres } from '../../utils/geo.js';

export class GoogleMapsAdapter extends MapsProviderInterface {
  constructor() {
    super('google-maps-platform');
  }

  isConfigured() {
    return Boolean(env.googleMapsApiKey);
  }

  async autocompleteDestinations(query) {
    const res = await axios.get('https://maps.googleapis.com/maps/api/place/autocomplete/json', {
      params: {
        input: query,
        types: '(cities)',
        key: env.googleMapsApiKey,
      },
      timeout: 6000,
    });

    if (res.data?.status && res.data.status !== 'OK' && res.data.status !== 'ZERO_RESULTS') {
      throw new Error(`Google Places Autocomplete error: ${res.data.status}`);
    }

    return (res.data?.predictions || []).map((p) => ({
      placeId: p.place_id,
      label: p.description,
      mainText: p.structured_formatting?.main_text || p.description,
      secondaryText: p.structured_formatting?.secondary_text || '',
    }));
  }

  async geocodeDestination(place) {
    const res = await axios.get('https://maps.googleapis.com/maps/api/geocode/json', {
      params: {
        address: place,
        key: env.googleMapsApiKey,
      },
      timeout: 6000,
    });

    const first = res.data?.results?.[0];
    if (!first) return null;

    return {
      formattedAddress: first.formatted_address,
      latitude: first.geometry.location.lat,
      longitude: first.geometry.location.lng,
      placeId: first.place_id,
    };
  }

  async getNearbyPlaces({ latitude, longitude, radius = 1500, category = 'all' }) {
    const typeMap = {
      restaurants: 'restaurant',
      attractions: 'tourist_attraction',
      shopping: 'shopping_mall',
      entertainment: 'art_gallery',
    };

    const targetTypes =
      category === 'all'
        ? ['restaurant', 'tourist_attraction', 'shopping_mall']
        : [typeMap[category] || 'tourist_attraction'];

    const results = [];
    for (const type of targetTypes) {
      const res = await axios.get('https://maps.googleapis.com/maps/api/place/nearbysearch/json', {
        params: {
          location: `${latitude},${longitude}`,
          radius,
          type,
          key: env.googleMapsApiKey,
        },
        timeout: 6000,
      });

      for (const place of (res.data?.results || []).slice(0, 4)) {
        const pLat = place.geometry?.location?.lat;
        const pLng = place.geometry?.location?.lng;
        results.push({
          id: place.place_id,
          category: type === 'restaurant' ? 'restaurants' : type === 'shopping_mall' ? 'shopping' : 'attractions',
          name: place.name,
          badge: type.replace('_', ' '),
          sublabel: place.vicinity || 'Nearby location',
          summary: place.vicinity || 'Verified Google Places listing.',
          note: place.rating ? `Rating ${place.rating} (${place.user_ratings_total || 0} reviews)` : 'Google Places entry',
          latitude: pLat,
          longitude: pLng,
          distanceMetres: pLat && pLng ? calculateDistanceMetres(latitude, longitude, pLat, pLng) : null,
          icon: type === 'restaurant' ? 'restaurant' : type === 'shopping_mall' ? 'shopping_bag' : 'photo_camera',
          highlightTag: place.opening_hours?.open_now ? 'Open now' : 'Nearby place',
          isSampleData: false,
        });
      }
    }

    return results.sort((a, b) => (a.distanceMetres ?? 9999) - (b.distanceMetres ?? 9999));
  }
}
