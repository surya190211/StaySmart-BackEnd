import axios from 'axios';
import { env } from '../config/env.js';

const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

let fxCache = {
  base: 'INR',
  ratesPerInr: null, // e.g. { USD: 0.0118, EUR: 0.0109 } (foreign units per 1 INR)
  fxTimestamp: null,
  fxDate: null,
  fxSource: null,
  fetchedAt: 0,
  lastError: null,
};

export function clearExchangeRatesCache() {
  fxCache = {
    base: 'INR',
    ratesPerInr: null,
    fxTimestamp: null,
    fxDate: null,
    fxSource: null,
    fetchedAt: 0,
    lastError: null,
  };
}

export function setExchangeRatesForTesting(ratesPerInr, meta = {}) {
  fxCache = {
    base: 'INR',
    ratesPerInr: { ...ratesPerInr },
    fxTimestamp: meta.timestamp || new Date().toISOString(),
    fxDate: meta.date || new Date().toISOString().slice(0, 10),
    fxSource: meta.source || 'Frankfurter / ECB Reference FX',
    fetchedAt: Date.now(),
    lastError: null,
  };
}

export async function refreshExchangeRates({ force = false, apiUrl = env.fxApiUrl } = {}) {
  if (
    !force &&
    fxCache.ratesPerInr &&
    Date.now() - fxCache.fetchedAt < FX_CACHE_TTL_MS
  ) {
    return fxCache;
  }

  try {
    const res = await axios.get(apiUrl, {
      params: { base: 'INR' },
      timeout: 5000,
    });
    const data = res.data;
    if (!data || !data.rates || typeof data.rates !== 'object') {
      throw new Error('FX provider returned unexpected payload.');
    }

    fxCache = {
      base: 'INR',
      ratesPerInr: data.rates,
      fxTimestamp: new Date().toISOString(),
      fxDate: data.date || new Date().toISOString().slice(0, 10),
      fxSource: `Frankfurter ECB Reference (${apiUrl})`,
      fetchedAt: Date.now(),
      lastError: null,
    };
    return fxCache;
  } catch (err) {
    fxCache = {
      ...fxCache,
      lastError: err.message,
    };
    return fxCache;
  }
}

export function getFxStatus() {
  const fresh =
    Boolean(fxCache.ratesPerInr) && Date.now() - fxCache.fetchedAt < FX_CACHE_TTL_MS;
  return {
    baseCurrency: 'INR',
    verified: fresh,
    fxSource: fxCache.fxSource,
    fxDate: fxCache.fxDate,
    fxTimestamp: fxCache.fxTimestamp,
    supportedCurrenciesCount: fxCache.ratesPerInr ? Object.keys(fxCache.ratesPerInr).length + 1 : 1,
    lastError: fxCache.lastError,
  };
}

export function formatINR(amount) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return null;
  }
  return '₹' + Number(Math.round(amount)).toLocaleString('en-IN');
}

export function normalizeToINR(amount, currency = 'INR') {
  const num = Number(amount);
  const code = String(currency || 'INR').toUpperCase();

  if (code === 'INR') {
    return {
      originalPrice: num,
      originalCurrency: 'INR',
      normalizedInr: Math.round(num),
      isConverted: false,
      fxVerified: true,
      fxTimestamp: new Date().toISOString(),
      fxSource: 'Native INR',
      conversionNote: null,
    };
  }

  const hasFreshCache =
    Boolean(fxCache.ratesPerInr) && Date.now() - fxCache.fetchedAt < FX_CACHE_TTL_MS;
  const unitsPerInr = hasFreshCache ? Number(fxCache.ratesPerInr[code]) : NaN;

  // Never invent INR=1 for unverified/unsupported currencies; surface original currency honestly.
  if (!Number.isFinite(unitsPerInr) || unitsPerInr <= 0) {
    return {
      originalPrice: num,
      originalCurrency: code,
      normalizedInr: null,
      isConverted: false,
      fxVerified: false,
      fxTimestamp: null,
      fxSource: null,
      conversionNote: `Live INR exchange rate unavailable for ${code}; displaying original provider currency (${code}).`,
    };
  }

  const inrRate = Number((1 / unitsPerInr).toFixed(4));
  return {
    originalPrice: num,
    originalCurrency: code,
    normalizedInr: Math.round(num / unitsPerInr),
    isConverted: true,
    fxVerified: true,
    fxTimestamp: fxCache.fxTimestamp,
    fxSource: fxCache.fxSource,
    conversionNote: `Converted from ${code} using ECB reference rate as of ${fxCache.fxDate} (1 ${code} ≈ ₹${inrRate.toFixed(
      2
    )}); verify live checkout total on provider.`,
  };
}

export function computeStayPricing({
  nightlyInr,
  taxesAndFeesInr = 0,
  nights = 1,
}) {
  const safeNights = Math.max(1, Number(nights) || 1);
  const baseStayInr = Math.round(nightlyInr * safeNights);
  const totalTaxesInr = Math.round(taxesAndFeesInr * safeNights);
  const totalStayInr = baseStayInr + totalTaxesInr;

  return {
    nights: safeNights,
    nightlyPriceInr: Math.round(nightlyInr),
    taxesPerNightInr: Math.round(taxesAndFeesInr),
    baseStayInr,
    totalTaxesInr,
    totalStayInr,
  };
}

export function calculateNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 4;
  const start = new Date(checkIn);
  const end = new Date(checkOut);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 4;
  const diffDays = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(1, Math.min(30, diffDays));
}
