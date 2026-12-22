import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..', '..');
const envFilePath = path.join(backendRoot, '.env');
const hasDotEnvFile = fs.existsSync(envFilePath);

dotenv.config({ path: envFilePath });

const isProd = process.env.NODE_ENV === 'production';
const PLACEHOLDER_PATTERN = /^(your_|replace_with|enter_|insert_|changeme|placeholder|<.*>$)/i;

export function isPlaceholderCredential(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return true;
  return PLACEHOLDER_PATTERN.test(trimmed);
}

if (isProd) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || isPlaceholderCredential(process.env.JWT_SECRET)) {
    throw new Error('JWT_SECRET must be set to a strong non-placeholder secret (minimum 32 chars) in production.');
  }
  if (
    !process.env.JWT_REFRESH_SECRET ||
    process.env.JWT_REFRESH_SECRET.length < 32 ||
    isPlaceholderCredential(process.env.JWT_REFRESH_SECRET)
  ) {
    throw new Error('JWT_REFRESH_SECRET must be set to a strong non-placeholder secret (minimum 32 chars) in production.');
  }
}

export const SUPPORTED_HOTEL_PROVIDERS = ['hotelbeds', 'amadeus', 'expedia_rapid', 'hostel_specialist'];
const VALID_MODES = new Set(['test', 'production']);

export function parseTrustProxy(rawValue) {
  if (rawValue === undefined || rawValue === null) return 0;
  if (typeof rawValue === 'number') {
    if (Number.isInteger(rawValue) && rawValue >= 0) return rawValue;
    throw new Error(
      `Invalid TRUST_PROXY value "${rawValue}". TRUST_PROXY must be a non-negative whole number of proxy hops (0 or unset for off). Never use "true".`
    );
  }
  const trimmed = String(rawValue).trim();
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid TRUST_PROXY value "${trimmed}". TRUST_PROXY must be a non-negative whole number of proxy hops (0 or unset for off). Never use "true".`
    );
  }
  return Number(trimmed);
}

const configuredProvidersRaw =
  process.env.HOTEL_PROVIDERS || process.env.HOTEL_PROVIDER || '';

export const env = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  hasDotEnvFile,
  envFilePath,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret:
    process.env.JWT_SECRET ||
    'staysmart-dev-only-jwt-secret-change-before-production-32chars',
  jwtRefreshSecret:
    process.env.JWT_REFRESH_SECRET ||
    'staysmart-dev-only-refresh-secret-change-before-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  exposeDevResetToken: process.env.EXPOSE_DEV_RESET_TOKEN === 'true',
  smtp: {
    host: (process.env.SMTP_HOST || '').trim(),
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: (process.env.SMTP_USER || '').trim(),
    pass: (process.env.SMTP_PASS || '').trim(),
    from: (process.env.SMTP_FROM || '').trim(),
  },
  aiProvider: (process.env.AI_PROVIDER || 'none').toLowerCase(),
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  fxApiUrl: (process.env.FX_API_URL || 'https://api.frankfurter.dev/v1/latest').trim(),
  searchCacheTtlMs: Number(process.env.SEARCH_CACHE_TTL_MS) || 120000,
  approvedRedirectDomains: (process.env.APPROVED_REDIRECT_DOMAINS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean),
  scoreWeights: {
    price: Number(process.env.SCORE_WEIGHT_PRICE) || 40,
    guestRating: Number(process.env.SCORE_WEIGHT_GUEST_RATING) || 30,
    facilities: Number(process.env.SCORE_WEIGHT_FACILITIES) || 15,
    location: Number(process.env.SCORE_WEIGHT_LOCATION) || 15,
  },
  hotelProviders: configuredProvidersRaw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p && p !== 'sample' && p !== 'none'),
  amadeus: {
    env: (process.env.AMADEUS_ENV || 'test').toLowerCase(),
    clientId: (process.env.AMADEUS_CLIENT_ID || process.env.HOTEL_API_KEY || '').trim(),
    clientSecret: (process.env.AMADEUS_CLIENT_SECRET || process.env.HOTEL_API_SECRET || '').trim(),
  },
  hotelbeds: {
    env: (process.env.HOTELBEDS_ENV || 'test').toLowerCase(),
    apiKey: (process.env.HOTELBEDS_API_KEY || '').trim(),
    apiSecret: (process.env.HOTELBEDS_API_SECRET || '').trim(),
  },
  expedia: {
    env: (process.env.EXPEDIA_ENV || 'test').toLowerCase(),
    apiKey: (process.env.EXPEDIA_API_KEY || '').trim(),
    apiSecret: (process.env.EXPEDIA_API_SECRET || '').trim(),
  },
  hostelSpecialist: {
    baseUrl: (process.env.HOSTEL_SUPPLIER_BASE_URL || '').trim(),
    apiKey: (process.env.HOSTEL_SUPPLIER_API_KEY || '').trim(),
  },
};

export function validateEnvironment(targetEnv = env) {
  const warnings = [];
  const errors = [];

  if (!targetEnv.hasDotEnvFile && targetEnv.hotelProviders.length === 0) {
    warnings.push(
      `No backend/.env file found at ${targetEnv.envFilePath}. Copy backend/.env.example to backend/.env and configure HOTEL_PROVIDERS + API credentials.`
    );
  }

  for (const id of targetEnv.hotelProviders) {
    if (!SUPPORTED_HOTEL_PROVIDERS.includes(id)) {
      errors.push(
        `Unknown hotel provider "${id}" in HOTEL_PROVIDERS. Supported providers: ${SUPPORTED_HOTEL_PROVIDERS.join(', ')}.`
      );
    }
  }

  if (!VALID_MODES.has(targetEnv.hotelbeds.env)) {
    errors.push(`Invalid HOTELBEDS_ENV "${targetEnv.hotelbeds.env}". Must be "test" or "production".`);
  }
  if (!VALID_MODES.has(targetEnv.amadeus.env)) {
    errors.push(`Invalid AMADEUS_ENV "${targetEnv.amadeus.env}". Must be "test" or "production".`);
  }
  if (!VALID_MODES.has(targetEnv.expedia.env)) {
    errors.push(`Invalid EXPEDIA_ENV "${targetEnv.expedia.env}". Must be "test" or "production".`);
  }

  const checkPair = (id, aLabel, aVal, bLabel, bVal) => {
    const enabled = targetEnv.hotelProviders.includes(id);
    const hasA = Boolean(aVal);
    const hasB = Boolean(bVal);
    const placeholderA = hasA && isPlaceholderCredential(aVal);
    const placeholderB = hasB && isPlaceholderCredential(bVal);

    if (enabled && (!hasA || !hasB)) {
      errors.push(`Provider "${id}" is enabled in HOTEL_PROVIDERS, but ${aLabel} or ${bLabel} is missing.`);
    } else if (placeholderA || placeholderB) {
      const targetMsg = `${id} has placeholder credentials (${aLabel}/${bLabel}); replace template text with real API credentials.`;
      if (enabled) errors.push(targetMsg);
      else warnings.push(targetMsg);
    }
  };

  checkPair('hotelbeds', 'HOTELBEDS_API_KEY', targetEnv.hotelbeds.apiKey, 'HOTELBEDS_API_SECRET', targetEnv.hotelbeds.apiSecret);
  checkPair('amadeus', 'AMADEUS_CLIENT_ID', targetEnv.amadeus.clientId, 'AMADEUS_CLIENT_SECRET', targetEnv.amadeus.clientSecret);
  checkPair('expedia_rapid', 'EXPEDIA_API_KEY', targetEnv.expedia.apiKey, 'EXPEDIA_API_SECRET', targetEnv.expedia.apiSecret);

  const anyProviderConfigured =
    (!isPlaceholderCredential(targetEnv.hotelbeds.apiKey) && !isPlaceholderCredential(targetEnv.hotelbeds.apiSecret)) ||
    (!isPlaceholderCredential(targetEnv.amadeus.clientId) && !isPlaceholderCredential(targetEnv.amadeus.clientSecret)) ||
    (!isPlaceholderCredential(targetEnv.expedia.apiKey) && !isPlaceholderCredential(targetEnv.expedia.apiSecret));

  if (targetEnv.hotelProviders.length === 0 && !anyProviderConfigured) {
    warnings.push(
      'HOTEL_PROVIDERS is empty. Hotel search endpoints will return HTTP 503 PROVIDER_NOT_CONFIGURED until real credentials (e.g. HOTEL_PROVIDERS=hotelbeds) are configured.'
    );
  }

  if (targetEnv.isProd || targetEnv.nodeEnv === 'production') {
    const smtp = targetEnv.smtp || {};
    const missingSmtp = [];
    if (isPlaceholderCredential(smtp.host)) missingSmtp.push('SMTP_HOST');
    if (isPlaceholderCredential(smtp.user)) missingSmtp.push('SMTP_USER');
    if (isPlaceholderCredential(smtp.pass)) missingSmtp.push('SMTP_PASS');
    if (isPlaceholderCredential(smtp.from)) missingSmtp.push('SMTP_FROM');
    if (missingSmtp.length > 0) {
      warnings.push(
        `Missing or placeholder SMTP configuration in production (${missingSmtp.join(', ')}); password reset emails cannot be sent until configured.`
      );
    }
  }

  if (targetEnv.trustProxy !== undefined) {
    try {
      parseTrustProxy(targetEnv.trustProxy);
    } catch (err) {
      errors.push(err.message);
    }
  }

  return {
    valid: errors.length === 0,
    hasDotEnvFile: targetEnv.hasDotEnvFile,
    errors,
    warnings,
  };
}
