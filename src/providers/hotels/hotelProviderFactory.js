import { env, isPlaceholderCredential, validateEnvironment } from '../../config/env.js';
import { AmadeusHotelAdapter } from './amadeusHotelAdapter.js';
import { HotelbedsAdapter } from './hotelbedsAdapter.js';
import { ExpediaRapidAdapter } from './expediaRapidAdapter.js';
import { HostelSpecialistAdapter } from './hostelSpecialistAdapter.js';
import { mergeVerifiedHotels } from '../../services/hotelMatcher.js';
import {
  buildPublicSearchCacheKey,
  getCachedSearchResult,
  getInFlightSearch,
  setCachedSearchResult,
  setInFlightSearch,
} from '../../services/searchCache.js';
import { ProviderError } from './providerError.js';
import { getProviderCircuitStatus } from './httpClient.js';
import { calculateDistanceMetres } from '../../utils/geo.js';

const adapters = {
  hotelbeds: new HotelbedsAdapter(),
  amadeus: new AmadeusHotelAdapter(),
  expedia_rapid: new ExpediaRapidAdapter(),
  hostel_specialist: new HostelSpecialistAdapter(),
};

// Short-lived in-memory index of canonical property metadata discovered during search.
// Cached offers MUST NEVER be represented as live availability.
const verifiedHotelIndex = new Map();
const verificationCache = new Map(); // providerId -> { operational, status, checkedAt, error? }

export async function verifyConfiguredProviders({ force = false } = {}) {
  const results = {};
  for (const [id, adapter] of Object.entries(adapters)) {
    const enabled =
      env.hotelProviders.length === 0 ? adapter.isConfigured() : env.hotelProviders.includes(id);
    if (!enabled) continue;
    const verification = await adapter.verifyCredentials({ force });
    verificationCache.set(id, verification);
    results[id] = verification;
  }
  return results;
}

export function getHotelProviderStatus() {
  const envValidation = validateEnvironment();
  const configured = [];
  const operational = [];
  const unavailable = [];

  for (const [id, adapter] of Object.entries(adapters)) {
    const enabledByList =
      env.hotelProviders.length === 0 ? adapter.isConfigured() : env.hotelProviders.includes(id);

    if (enabledByList && adapter.isConfigured()) {
      const verification = verificationCache.get(id) || {
        operational: false,
        status: 'unverified',
        checkedAt: null,
      };
      const entry = {
        id,
        name: adapter.displayName,
        status: verification.operational ? 'operational' : verification.status,
        credentialsPresent: true,
        operational: Boolean(verification.operational),
        lastVerifiedAt: verification.checkedAt || null,
        circuitBreaker: getProviderCircuitStatus(id),
        capabilities: adapter.getCapabilities(),
        ...(verification.error ? { error: verification.error } : {}),
      };
      configured.push(entry);
      if (verification.operational) {
        operational.push(entry);
      }
    } else {
      const rawKey =
        id === 'hotelbeds'
          ? env.hotelbeds.apiKey
          : id === 'amadeus'
            ? env.amadeus.clientId
            : id === 'expedia_rapid'
              ? env.expedia.apiKey
              : env.hostelSpecialist?.apiKey;
      const hasPlaceholder = Boolean(rawKey) && isPlaceholderCredential(rawKey);
      unavailable.push({
        id,
        name: adapter.displayName,
        status: hasPlaceholder
          ? 'invalid_placeholder'
          : enabledByList
            ? 'missing_credentials'
            : 'not_enabled',
        capabilities: adapter.getCapabilities(),
      });
    }
  }

  return {
    configuredCount: configured.length,
    operationalCount: operational.length,
    activeProviders: configured,
    inactiveProviders: unavailable,
    hasConfiguredCredentials: configured.length > 0,
    hasLiveProvider: operational.length > 0,
    envValidation: {
      valid: envValidation.valid,
      hasDotEnvFile: envValidation.hasDotEnvFile,
      errors: envValidation.errors,
      warnings: envValidation.warnings,
    },
    note:
      operational.length > 0
        ? `Verified operational providers: ${operational.map((p) => p.name).join(', ')}.`
        : configured.length > 0
          ? `Provider credentials present for ${configured.map((p) => p.name).join(', ')}, awaiting live API verification.`
          : 'No authorized hotel data provider credentials configured. StaySmart returns honest empty/unconfigured states rather than fictional hotels.',
  };
}

export function getConfiguredAdapters() {
  const list = [];
  for (const [id, adapter] of Object.entries(adapters)) {
    const explicitlyRequested = env.hotelProviders.includes(id);
    if ((explicitlyRequested && adapter.isConfigured()) || (env.hotelProviders.length === 0 && adapter.isConfigured())) {
      list.push(adapter);
    } else if (explicitlyRequested && !adapter.isConfigured()) {
      throw new ProviderError(
        `Hotel provider "${id}" is enabled in HOTEL_PROVIDERS, but its API credentials are missing or still set to template placeholders in backend/.env.`,
        {
          statusCode: 503,
          code: 'PROVIDER_NOT_CONFIGURED',
          providerId: id,
        }
      );
    }
  }
  return list;
}

export async function searchVerifiedHotels(criteria, customAdapters = null) {
  const activeAdapters = Array.isArray(customAdapters) ? customAdapters : getConfiguredAdapters();

  if (activeAdapters.length === 0) {
    const envNote = env.hasDotEnvFile
      ? 'Set HOTEL_PROVIDERS=hotelbeds with HOTELBEDS_API_KEY and HOTELBEDS_API_SECRET in backend/.env.'
      : 'Create backend/.env from backend/.env.example and set HOTEL_PROVIDERS=hotelbeds with valid Hotelbeds, Amadeus, or Expedia Rapid credentials.';
    throw new ProviderError(
      `No authorized hotel data provider credentials are configured on the server. ${envNote}`,
      {
        statusCode: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
        providerId: 'none',
      }
    );
  }

  const useCache = !Array.isArray(customAdapters) && !criteria.refresh;
  const cacheKey = useCache ? buildPublicSearchCacheKey(criteria) : null;

  if (useCache && cacheKey) {
    const cached = getCachedSearchResult(cacheKey);
    if (cached) {
      return {
        ...cached.value,
        fromSearchCache: true,
        cachedAt: new Date(cached.createdAt).toISOString(),
        cacheExpiresAt: new Date(cached.expiresAt).toISOString(),
      };
    }

    const inFlight = getInFlightSearch(cacheKey);
    if (inFlight) {
      return inFlight;
    }
  }

  const runSearchPromise = (async () => {
    const providerErrors = [];
    const rawHotelRecords = [];

    await Promise.all(
      activeAdapters.map(async (adapter) => {
        try {
          const records = await adapter.searchHotels(criteria);
          verificationCache.set(adapter.name, {
            operational: true,
            status: 'operational',
            checkedAt: new Date().toISOString(),
          });
          rawHotelRecords.push(...records);
        } catch (err) {
          if (err.code === 'PROVIDER_AUTH_FAILED') {
            verificationCache.set(adapter.name, {
              operational: false,
              status: 'auth_failed',
              checkedAt: new Date().toISOString(),
              error: err.message,
            });
          }
          providerErrors.push({
            providerId: adapter.name,
            code: err.code || 'PROVIDER_UNAVAILABLE',
            statusCode: err.statusCode || 503,
            message: err.message,
          });
        }
      })
    );

    if (
      rawHotelRecords.length === 0 &&
      providerErrors.length > 0 &&
      providerErrors.length === activeAdapters.length
    ) {
      const first = providerErrors[0];
      throw new ProviderError(first.message, {
        statusCode: first.statusCode,
        code: first.code,
        providerId: first.providerId,
      });
    }

    const merged = mergeVerifiedHotels(rawHotelRecords);

    for (const hotel of merged) {
      verifiedHotelIndex.set(hotel.internalHotelId, hotel);
      for (const src of hotel.sources || []) {
        verifiedHotelIndex.set(`${src.providerId}__${src.providerHotelId}`, hotel);
      }
    }

    const resultPayload = {
      hotels: merged,
      providerErrors,
      providersQueried: activeAdapters.map((a) => a.name),
      capabilities: Object.fromEntries(activeAdapters.map((a) => [a.name, a.getCapabilities()])),
      fromSearchCache: false,
      retrievedAt: new Date().toISOString(),
    };

    if (useCache && cacheKey) {
      setCachedSearchResult(cacheKey, resultPayload);
    }

    return resultPayload;
  })();

  if (useCache && cacheKey) {
    setInFlightSearch(cacheKey, runSearchPromise);
  }

  return runSearchPromise;
}

export function getCachedVerifiedHotel(internalOrProviderId) {
  const existing = verifiedHotelIndex.get(internalOrProviderId);
  if (!existing) return null;
  // Never represent index snapshots as live offers: move offers to historicalOffers explicitly.
  return {
    ...existing,
    offers: [],
    historicalOffers: (existing.offers || []).map((o) => ({
      ...o,
      isCached: true,
      isHistorical: true,
      availabilityStatus: 'UNVERIFIED_CACHED',
    })),
    isLiveAvailability: false,
  };
}

export async function refreshVerifiedHotelOffers(hotelId, criteria, customAdapters = null) {
  const rawExisting = verifiedHotelIndex.get(hotelId) || null;
  const activeAdapters = Array.isArray(customAdapters) ? customAdapters : getConfiguredAdapters();

  if (activeAdapters.length === 0) {
    throw new ProviderError(
      'No authorized hotel provider credentials configured.',
      { statusCode: 503, code: 'PROVIDER_NOT_CONFIGURED', providerId: 'none' }
    );
  }

  if (!rawExisting) {
    const [pId, rawId] = String(hotelId).split('__');
    const adapter =
      activeAdapters.find((a) => a.name === pId) || adapters[pId];
    if (adapter && (customAdapters || adapter.isConfigured()) && rawId && typeof adapter.getHotelOffers === 'function') {
      const records = await adapter.getHotelOffers(rawId, criteria);
      if (records.length > 0) {
        const merged = mergeVerifiedHotels(records)[0];
        verifiedHotelIndex.set(merged.internalHotelId, merged);
        return { ...merged, isLiveAvailability: true, historicalOffers: [], providerErrors: [] };
      }
    }
    return null;
  }

  const refreshedRecords = [];
  const providerErrors = [];

  await Promise.all(
    (rawExisting.sources || []).map(async (src) => {
      const adapter =
        activeAdapters.find((a) => a.name === src.providerId) || adapters[src.providerId];
      if (!adapter || (!customAdapters && !adapter.isConfigured()) || typeof adapter.getHotelOffers !== 'function') {
        return;
      }
      try {
        const records = await adapter.getHotelOffers(src.providerHotelId, criteria);
        refreshedRecords.push(...records);
      } catch (err) {
        providerErrors.push({
          providerId: src.providerId,
          code: err.code || 'PROVIDER_UNAVAILABLE',
          message: err.message,
        });
      }
    })
  );

  // If ALL providers failed or returned zero live availability, NEVER serve stale offers as live!
  if (refreshedRecords.length === 0) {
    return {
      ...rawExisting,
      offers: [],
      historicalOffers: (rawExisting.offers || []).map((o) => ({
        ...o,
        isCached: true,
        isHistorical: true,
        availabilityStatus: 'UNVERIFIED_CACHED',
      })),
      isLiveAvailability: false,
      providerErrors,
    };
  }

  const merged = mergeVerifiedHotels(refreshedRecords)[0];
  verifiedHotelIndex.set(merged.internalHotelId, merged);
  return {
    ...merged,
    historicalOffers: [],
    isLiveAvailability: true,
    providerErrors,
  };
}

export async function revalidateProviderOffer(providerId, offerId, previousTotals = {}) {
  const adapter = adapters[providerId];
  if (!adapter || !adapter.isConfigured()) {
    throw new ProviderError(`Provider "${providerId}" is not configured.`, {
      statusCode: 503,
      code: 'PROVIDER_NOT_CONFIGURED',
      providerId,
    });
  }
  if (typeof adapter.revalidateOffer !== 'function') {
    throw new ProviderError(`Offer revalidation is not supported for "${providerId}".`, {
      statusCode: 501,
      code: 'NOT_SUPPORTED',
      providerId,
    });
  }

  const freshOffer = await adapter.revalidateOffer(offerId);
  const { previousTotalInr = null, previousTotalPrice = null } = previousTotals || {};

  const changedByInr =
    typeof previousTotalInr === 'number' &&
    typeof freshOffer.normalizedTotalInr === 'number' &&
    freshOffer.normalizedTotalInr !== previousTotalInr;
  const changedByOrig =
    typeof previousTotalPrice === 'number' &&
    Math.abs(Number(freshOffer.totalPrice) - previousTotalPrice) > 0.01;

  const priceChanged = changedByInr || changedByOrig;

  if (priceChanged && freshOffer.availabilityStatus === 'AVAILABLE') {
    return {
      ...freshOffer,
      availabilityStatus: 'PRICE_CHANGED',
      rateVerified: true,
      priceChanged: true,
      previousTotalInr,
      previousTotalPrice,
      priceDifferenceInr:
        typeof previousTotalInr === 'number' && typeof freshOffer.normalizedTotalInr === 'number'
          ? freshOffer.normalizedTotalInr - previousTotalInr
          : null,
    };
  }

  return {
    ...freshOffer,
    rateVerified: true,
    priceChanged: false,
    previousTotalInr,
    previousTotalPrice,
    priceDifferenceInr: 0,
  };
}

/**
 * Returns verified hotels/hostels within `radiusMetres` of an anchor coordinate or property,
 * excluding Google Places entries so bookable inventory stays strictly separated from POIs.
 */
export function findNearbyVerifiedStays({
  latitude,
  longitude,
  excludeHotelId = null,
  radiusMetres = 500,
  maxNightlyInr = null,
  limit = 6,
} = {}) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return [];
  const seen = new Set();
  const candidates = [];

  for (const hotel of verifiedHotelIndex.values()) {
    if (!hotel || seen.has(hotel.internalHotelId)) continue;
    seen.add(hotel.internalHotelId);
    if (excludeHotelId && hotel.internalHotelId === excludeHotelId) continue;
    if (typeof hotel.latitude !== 'number' || typeof hotel.longitude !== 'number') continue;

    const dist = calculateDistanceMetres(latitude, longitude, hotel.latitude, hotel.longitude);
    if (dist > radiusMetres) continue;

    const nightly = hotel.offers?.[0]?.normalizedNightlyInr ?? hotel.lowestNightlyInr ?? null;
    if (typeof maxNightlyInr === 'number' && typeof nightly === 'number' && nightly > maxNightlyInr * 1.15) {
      continue;
    }

    candidates.push({
      hotelId: hotel.internalHotelId,
      providerId: hotel.providerId,
      providerHotelId: hotel.providerHotelId,
      hotelName: hotel.hotelName,
      propertyType: hotel.propertyType || 'hotel',
      propertyTypeLabel: hotel.propertyTypeLabel || 'Hotel',
      city: hotel.city,
      country: hotel.country,
      distanceMetres: dist,
      lowestTotalInr: hotel.offers?.[0]?.normalizedTotalInr ?? hotel.lowestTotalInr ?? null,
      hasLiveAvailability: Array.isArray(hotel.offers) && hotel.offers.length > 0,
      starRating: hotel.starRating ?? null,
      guestRating: hotel.guestRating ?? null,
      ratingSource: hotel.ratingSource || null,
      isVerifiedStay: true,
    });
  }

  return candidates
    .sort((a, b) => {
      const aCost = typeof a.lowestTotalInr === 'number' ? a.lowestTotalInr : Number.MAX_SAFE_INTEGER;
      const bCost = typeof b.lowestTotalInr === 'number' ? b.lowestTotalInr : Number.MAX_SAFE_INTEGER;
      if (aCost !== bCost) return aCost - bCost;
      return a.distanceMetres - b.distanceMetres;
    })
    .slice(0, limit);
}

export { adapters as HOTEL_ADAPTERS };
