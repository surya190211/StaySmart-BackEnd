import { env } from '../../config/env.js';
import { GoogleMapsAdapter } from './googleMapsAdapter.js';
import { FallbackMapsProvider } from './fallbackMapsProvider.js';

const googleAdapter = new GoogleMapsAdapter();
const fallbackProvider = new FallbackMapsProvider();

export function getMapsProviderStatus() {
  const active = googleAdapter.isConfigured();
  return {
    activeProvider: active ? googleAdapter.name : fallbackProvider.name,
    isLiveApi: active,
    isSampleData: !active,
    note: active
      ? 'Google Maps Platform Places & Geocoding API configured.'
      : 'GOOGLE_MAPS_API_KEY not configured; using curated location coordinates and sample nearby places.',
  };
}

export function getActiveMapsProvider() {
  return googleAdapter.isConfigured() ? googleAdapter : fallbackProvider;
}

export function getFallbackMapsProvider() {
  return fallbackProvider;
}
