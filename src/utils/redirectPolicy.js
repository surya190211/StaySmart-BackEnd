import { env } from '../config/env.js';

const DEFAULT_PROVIDER_DOMAINS = {
  expedia_rapid: ['www.expedia.com', 'www.expedia.co.in', 'expedia.com', 'expedia.co.in', 'www.hotels.com', 'hotels.com'],
  expedia_redirect: ['www.expedia.com', 'www.expedia.co.in', 'expedia.com', 'expedia.co.in', 'www.hotels.com', 'hotels.com'],
  booking_affiliate: ['www.booking.com', 'booking.com', 'sp.booking.com'],
  hostelworld: ['www.hostelworld.com', 'hostelworld.com'],
  hostel_specialist: ['www.hostelworld.com', 'hostelworld.com'],
  agoda: ['www.agoda.com', 'agoda.com'],
};

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /\.local$/i,
];

export function getApprovedDomainsForProvider(providerId) {
  const key = String(providerId || '').toLowerCase();
  const base = DEFAULT_PROVIDER_DOMAINS[key] || [];
  const extra = Array.isArray(env.approvedRedirectDomains) ? env.approvedRedirectDomains : [];
  return Array.from(new Set([...base, ...extra].map((d) => d.toLowerCase())));
}

export function validateOutboundRedirectUrl(rawUrl, providerId) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return {
      valid: false,
      code: 'MISSING_OUTBOUND_URL',
      reason: 'Provider did not supply an outbound booking URL for this offer.',
      url: null,
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      valid: false,
      code: 'INVALID_OUTBOUND_URL',
      reason: 'Outbound URL is malformed.',
      url: null,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      code: 'INSECURE_REDIRECT_URL',
      reason: 'Only HTTPS destination URLs are permitted for external booking redirects.',
      url: null,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      code: 'UNAPPROVED_REDIRECT_DOMAIN',
      reason: 'Destination URLs containing embedded credentials are blocked.',
      url: null,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_HOST_PATTERNS.some((pat) => pat.test(hostname))) {
    return {
      valid: false,
      code: 'UNAPPROVED_REDIRECT_DOMAIN',
      reason: `Private or local destination host "${hostname}" is blocked.`,
      url: null,
    };
  }

  // Reject raw JSON API endpoints (never redirect browser users to REST API hosts like api.amadeus.com / api.ean.com)
  if (/^(test\.)?api\./i.test(hostname)) {
    return {
      valid: false,
      code: 'API_ENDPOINT_NOT_REDIRECTABLE',
      reason: `Backend API endpoint host "${hostname}" is not a customer-facing checkout URL.`,
      url: null,
    };
  }

  const approved = getApprovedDomainsForProvider(providerId);
  const isApproved = approved.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );

  if (!isApproved) {
    return {
      valid: false,
      code: 'UNAPPROVED_REDIRECT_DOMAIN',
      reason: `Domain "${hostname}" is not on StaySmart's approved provider allowlist for "${providerId}".`,
      url: null,
    };
  }

  return {
    valid: true,
    code: 'APPROVED',
    reason: null,
    hostname,
    url: parsed.toString(),
  };
}
