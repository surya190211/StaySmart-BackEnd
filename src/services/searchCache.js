import crypto from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Short-lived normalized hotel search cache + in-flight request deduplication.
 * Cache keys ONLY depend on destination, dates, and occupancy — NEVER user-private tokens/profiles.
 */
const DEFAULT_TTL_MS = 120 * 1000; // 2 minutes

const searchResultCache = new Map(); // key -> { value, createdAt, expiresAt }
const inFlightRequests = new Map(); // key -> Promise

export function getSearchCacheTtlMs() {
  return Number(env.searchCacheTtlMs) > 0 ? Number(env.searchCacheTtlMs) : DEFAULT_TTL_MS;
}

export function buildPublicSearchCacheKey(criteria = {}) {
  const payload = {
    destination: String(criteria.destination || '').trim().toLowerCase(),
    destinationCode: criteria.destinationCode ? String(criteria.destinationCode).toUpperCase() : '',
    checkIn: String(criteria.checkIn || ''),
    checkOut: String(criteria.checkOut || ''),
    adults: Number(criteria.adults ?? criteria.guests) || 2,
    children: Number(criteria.children) || 0,
    childrenAges: Array.isArray(criteria.childrenAges) ? criteria.childrenAges.map(Number) : [],
    rooms: Number(criteria.rooms) || 1,
    providers: [...(env.hotelProviders || [])].sort(),
  };
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex');
}

export function getCachedSearchResult(key) {
  const entry = searchResultCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchResultCache.delete(key);
    return null;
  }
  return entry;
}

export function setCachedSearchResult(key, value, ttlMs = getSearchCacheTtlMs()) {
  if (ttlMs <= 0) return;
  const now = Date.now();
  searchResultCache.set(key, {
    value,
    createdAt: now,
    expiresAt: now + ttlMs,
  });
}

export function getInFlightSearch(key) {
  return inFlightRequests.get(key) || null;
}

export function setInFlightSearch(key, promise) {
  inFlightRequests.set(key, promise);
  promise
    .finally(() => {
      if (inFlightRequests.get(key) === promise) {
        inFlightRequests.delete(key);
      }
    })
    .catch(() => {});
}

export function clearSearchCache() {
  searchResultCache.clear();
  inFlightRequests.clear();
}

export function getSearchCacheStats() {
  const now = Date.now();
  let activeEntries = 0;
  for (const [k, entry] of searchResultCache.entries()) {
    if (now > entry.expiresAt) {
      searchResultCache.delete(k);
    } else {
      activeEntries++;
    }
  }
  return {
    ttlMs: getSearchCacheTtlMs(),
    activeEntries,
    inFlightCount: inFlightRequests.size,
  };
}
