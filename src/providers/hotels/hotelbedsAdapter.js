import crypto from 'node:crypto';
import { HotelProviderInterface } from './hotelProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { requestWithRetry } from './httpClient.js';
import { ProviderError } from './providerError.js';
import { normalizeHotelRecord, normalizeOfferRecord } from '../../services/hotelNormalization.js';

const BOARD_CODE_LABELS = {
  RO: 'Room Only',
  BB: 'Bed & Breakfast',
  HB: 'Half Board',
  FB: 'Full Board',
  AI: 'All Inclusive',
  SC: 'Self Catering',
  CB: 'Continental Breakfast',
  AB: 'American Breakfast',
};

const CONTENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const STATUS_CACHE_TTL_MS = 5 * 60 * 1000;

export function classifyHotelbedsPropertyType(content = {}, fallbackName = '') {
  const accCode = String(
    content.accommodationTypeCode || content.accommodationType?.code || ''
  ).toUpperCase();
  const accDesc = String(
    content.accommodationType?.typeDescription ||
      content.accommodationType?.typeMultiDescription?.content ||
      ''
  ).toLowerCase();
  const catDesc = String(content.categoryGroupCode || content.category?.description?.content || '').toLowerCase();
  const title = String(content.name?.content || fallbackName || '').toLowerCase();

  if (accCode === 'S' || accCode === 'HS' || /hostel|albergue/.test(accDesc) || /\bhostel\b/.test(title)) {
    return { propertyType: 'hostel', propertyTypeLabel: 'Hostel', accommodationTypeCode: accCode || null };
  }
  if (accCode === 'A' || accCode === 'AP' || accCode === 'AT' || /apart|aparthotel|condo|studio|villa/.test(accDesc)) {
    return { propertyType: 'apartment', propertyTypeLabel: 'Apartment / Residence', accommodationTypeCode: accCode || null };
  }
  if (accCode === 'R' || /resort|complex/.test(accDesc) || /resort/.test(catDesc)) {
    return { propertyType: 'resort', propertyTypeLabel: 'Resort', accommodationTypeCode: accCode || null };
  }
  if (accCode === 'P' || accCode === 'G' || /guest\s*house|pension|bed\s*&?\s*breakfast|riad|lodge|homestay/.test(accDesc)) {
    return { propertyType: 'guesthouse', propertyTypeLabel: 'Guesthouse', accommodationTypeCode: accCode || null };
  }
  if (!accCode || accCode === 'H' || /hotel/.test(accDesc)) {
    return { propertyType: 'hotel', propertyTypeLabel: 'Hotel', accommodationTypeCode: accCode || 'H' };
  }

  return {
    propertyType: 'other',
    propertyTypeLabel: content.accommodationType?.typeDescription || accCode,
    accommodationTypeCode: accCode,
  };
}

export function classifyHotelbedsRoomDormType(room = {}) {
  const roomText = `${room.name || ''} ${room.code || ''}`.toLowerCase();
  if (/(female|women|ladies)[\s\-]*(only)?[\s\-]*(dorm|dormitory|bunk|bed)/.test(roomText)) {
    return { roomCategory: 'female_dorm', occupancyBasis: 'per_bed' };
  }
  if (/(male|men|boys)[\s\-]*(only)?[\s\-]*(dorm|dormitory|bunk|bed)/.test(roomText)) {
    return { roomCategory: 'male_dorm', occupancyBasis: 'per_bed' };
  }
  if (/\b(dorm|dormitory|bunk|mixed\s*dorm|bed\s+in)\b/.test(roomText)) {
    return { roomCategory: 'shared_dorm', occupancyBasis: 'per_bed' };
  }
  return { roomCategory: 'private_room', occupancyBasis: 'per_room' };
}

export class HotelbedsAdapter extends HotelProviderInterface {
  constructor() {
    super('hotelbeds');
    this.displayName = 'Hotelbeds APItude';
    this.contentCache = new Map(); // code -> { data, fetchedAt }
    this.destinationCatalogs = new Map(); // scopeKey ('IN' | 'GLOBAL') -> { items, fetchedAt }
    this.accommodationTypesCatalog = { items: null, fetchedAt: 0 };
    this.operationalCache = { result: null, checkedAt: 0 };
  }

  get baseUrl() {
    return env.hotelbeds.env === 'production'
      ? 'https://api.hotelbeds.com'
      : 'https://api.test.hotelbeds.com';
  }

  getCapabilities() {
    return {
      propertyTypes: ['hotel', 'hostel', 'resort', 'apartment', 'guesthouse', 'other'],
      supportsHostels: true,
      supportsDormBeds: false,
      supportsRealTimeCheckRate: true,
      suppliesImages: true,
      suppliesOutboundBookingUrl: false,
      supportsPublicRedirectUrl: false,
      requiresPartnerAffiliateForRedirect: true,
      environment: env.hotelbeds.env,
      notes:
        'Hotelbeds APItude (hotel-api 1.0) is a B2B wholesale booking API issuing rateKey tokens for server-side booking fulfillment rather than public consumer redirect URLs. External user redirection requires an approved affiliate link-off provider.',
    };
  }

  isConfigured() {
    return (
      !isPlaceholderCredential(env.hotelbeds.apiKey) &&
      !isPlaceholderCredential(env.hotelbeds.apiSecret)
    );
  }

  buildHeaders() {
    if (!this.isConfigured()) {
      throw new ProviderError(
        'Hotelbeds API credentials (HOTELBEDS_API_KEY, HOTELBEDS_API_SECRET) are missing or still set to template placeholders.',
        {
          statusCode: 503,
          code: 'PROVIDER_NOT_CONFIGURED',
          providerId: this.name,
        }
      );
    }
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHash('sha256')
      .update(`${env.hotelbeds.apiKey}${env.hotelbeds.apiSecret}${timestamp}`)
      .digest('hex');

    return {
      'Api-key': env.hotelbeds.apiKey,
      'X-Signature': signature,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  async verifyCredentials({ force = false } = {}) {
    if (!this.isConfigured()) {
      const result = {
        operational: false,
        status: env.hotelbeds.apiKey || env.hotelbeds.apiSecret ? 'invalid_placeholder' : 'missing_credentials',
        environment: env.hotelbeds.env,
        checkedAt: new Date().toISOString(),
        error: 'Valid Hotelbeds API key and secret are not configured.',
      };
      this.operationalCache = { result, checkedAt: Date.now() };
      return result;
    }

    if (!force && this.operationalCache.result && Date.now() - this.operationalCache.checkedAt < STATUS_CACHE_TTL_MS) {
      return this.operationalCache.result;
    }

    try {
      const res = await requestWithRetry(
        {
          method: 'GET',
          url: `${this.baseUrl}/hotel-api/1.0/status`,
          headers: this.buildHeaders(),
        },
        { providerId: this.name, maxRetries: 1, timeoutMs: 5000 }
      );

      const statusText = String(res.data?.status || 'OK').toUpperCase();
      const result = {
        operational: statusText === 'OK' || statusText === 'UP',
        status: statusText === 'OK' || statusText === 'UP' ? 'operational' : 'degraded',
        environment: env.hotelbeds.env,
        apiStatus: statusText,
        checkedAt: new Date().toISOString(),
      };
      this.operationalCache = { result, checkedAt: Date.now() };
      return result;
    } catch (err) {
      const result = {
        operational: false,
        status:
          err.code === 'PROVIDER_AUTH_FAILED'
            ? 'auth_failed'
            : err.code === 'PROVIDER_RATE_LIMITED'
              ? 'quota_exceeded'
              : 'unreachable',
        code: err.code || 'PROVIDER_UNAVAILABLE',
        environment: env.hotelbeds.env,
        checkedAt: new Date().toISOString(),
        error: err.message,
      };
      this.operationalCache = { result, checkedAt: Date.now() };
      return result;
    }
  }

  buildOccupanciesPayload(criteria = {}) {
    const rooms = Math.max(1, Number(criteria.rooms) || 1);
    const adults = Math.max(1, Number(criteria.adults ?? criteria.guests) || 2);
    const children = Math.max(0, Number(criteria.children) || 0);
    const childrenAges = Array.isArray(criteria.childrenAges) ? criteria.childrenAges : [];

    const occupancy = {
      rooms,
      adults,
      children,
    };

    if (children > 0) {
      const paxes = [];
      for (let i = 0; i < adults; i++) {
        paxes.push({ type: 'AD', age: 30 });
      }
      for (let i = 0; i < children; i++) {
        paxes.push({ type: 'CH', age: Math.max(0, Math.min(17, Number(childrenAges[i] ?? 8))) });
      }
      occupancy.paxes = paxes;
    }

    return [occupancy];
  }

  async getDestinationsCatalog({ countryCode } = {}) {
    const scopeKey = countryCode ? String(countryCode).toUpperCase() : 'GLOBAL';
    const cached = this.destinationCatalogs.get(scopeKey);
    if (cached && Date.now() - cached.fetchedAt < CONTENT_CACHE_TTL_MS) {
      return cached.items;
    }

    const params = {
      fields: 'code,name,countryCode',
      language: 'ENG',
      from: 1,
      to: 1000,
    };
    if (countryCode) {
      params.countryCodes = scopeKey;
    }

    const res = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/hotel-content-api/1.0/locations/destinations`,
        headers: this.buildHeaders(),
        params,
      },
      { providerId: this.name, maxRetries: 1, timeoutMs: 8000 }
    );

    const items = res.data?.destinations || [];
    this.destinationCatalogs.set(scopeKey, { items, fetchedAt: Date.now() });
    return items;
  }

  /**
   * Authoritative resolution against Hotelbeds Content API destinations catalog.
   * Never blindly assumes airport IATA codes equal Hotelbeds Atlas destination codes.
   */
  async resolveDestinationCode(destination = '') {
    const clean = String(destination || '').trim();
    if (!clean) return null;

    if (/^[A-Z]{3}$/.test(clean)) {
      return { code: clean, source: 'explicit_destination_code' };
    }

    const cityToken = clean.split(',')[0].trim().toLowerCase();
    const isIndiaQuery = /\bindia\b/i.test(clean);

    try {
      const catalog = await this.getDestinationsCatalog(
        isIndiaQuery ? { countryCode: 'IN' } : {}
      );

      const getName = (d) => String(d.name?.content || d.name || '').trim().toLowerCase();

      // 1. Exact destination name match in Hotelbeds Atlas catalog
      const exact = catalog.find(
        (d) => getName(d) === cityToken || String(d.code || '').toLowerCase() === cityToken
      );
      if (exact?.code) {
        return { code: exact.code, source: 'hotelbeds_content_catalog_exact' };
      }

      // 2. Partial word match only when unique (avoid arbitrary single match for multi-zone coasts like Goa)
      const prefixMatches = catalog.filter(
        (d) => getName(d).startsWith(cityToken) || getName(d).includes(`(${cityToken})`)
      );
      if (prefixMatches.length === 1 && prefixMatches[0].code) {
        return { code: prefixMatches[0].code, source: 'hotelbeds_content_catalog_unique' };
      }

      return null;
    } catch (err) {
      if (
        err instanceof ProviderError &&
        [
          'CIRCUIT_OPEN',
          'PROVIDER_AUTH_FAILED',
          'PROVIDER_RATE_LIMITED',
          'PROVIDER_DNS_FAILED',
          'PROVIDER_NETWORK_ERROR',
          'PROVIDER_TIMEOUT',
        ].includes(err.code)
      ) {
        throw err;
      }
      // Do not guess unverified airport IATA codes if catalog lookup has no match; let geolocation search take over safely
      return null;
    }
  }

  async getAccommodationTypes() {
    if (
      this.accommodationTypesCatalog.items &&
      Date.now() - this.accommodationTypesCatalog.fetchedAt < CONTENT_CACHE_TTL_MS
    ) {
      return this.accommodationTypesCatalog.items;
    }

    const res = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/hotel-content-api/1.0/types/accommodations`,
        headers: this.buildHeaders(),
        params: { fields: 'all', language: 'ENG', from: 1, to: 100 },
      },
      { providerId: this.name, maxRetries: 1, timeoutMs: 6000 }
    );

    const items = res.data?.accommodations || [];
    this.accommodationTypesCatalog = { items, fetchedAt: Date.now() };
    return items;
  }

  async fetchContentByCodes(hotelCodes = []) {
    const contentByCode = new Map();
    const uncached = [];
    const now = Date.now();

    for (const rawCode of hotelCodes) {
      const code = String(rawCode);
      const cached = this.contentCache.get(code);
      if (cached && now - cached.fetchedAt < CONTENT_CACHE_TTL_MS) {
        contentByCode.set(code, cached.data);
      } else {
        uncached.push(code);
      }
    }

    if (uncached.length === 0) {
      return contentByCode;
    }

    try {
      const contentRes = await requestWithRetry(
        {
          method: 'GET',
          url: `${this.baseUrl}/hotel-content-api/1.0/hotels`,
          headers: this.buildHeaders(),
          params: { codes: uncached.join(','), fields: 'all', language: 'ENG' },
        },
        { providerId: this.name, maxRetries: 1, timeoutMs: 8000 }
      );
      for (const item of contentRes.data?.hotels || []) {
        const key = String(item.code);
        this.contentCache.set(key, { data: item, fetchedAt: Date.now() });
        contentByCode.set(key, item);
      }
    } catch {
      // Static enrichment failure never fabricates metadata; availability fields remain intact
    }

    return contentByCode;
  }

  normalizeRateToOffer(providerHotelId, currency, room, rate, criteria = {}, { rateVerified = false } = {}) {
    const net = Number(rate.net || 0);
    const taxesList = Array.isArray(rate.taxes?.taxes) ? rate.taxes.taxes : [];
    const includedTaxes = taxesList
      .filter((t) => t.included)
      .reduce((sum, t) => sum + Number(t.clientAmount ?? t.amount ?? 0), 0);
    const excludedTaxes = taxesList
      .filter((t) => !t.included)
      .reduce((sum, t) => sum + Number(t.clientAmount ?? t.amount ?? 0), 0);

    const taxesTotal = Number((includedTaxes + excludedTaxes).toFixed(2));
    const total = rate.taxes?.allIncluded
      ? net
      : Number((net + excludedTaxes).toFixed(2));
    const base = Math.max(0, Number((total - taxesTotal).toFixed(2)));
    const serviceCharges =
      typeof rate.serviceFee === 'number' && Number.isFinite(rate.serviceFee) ? rate.serviceFee : null;
    const otherFees =
      typeof rate.resortFee === 'number' && Number.isFinite(rate.resortFee) ? rate.resortFee : null;

    const firstCancelFrom = rate.cancellationPolicies?.[0]?.from ? new Date(rate.cancellationPolicies[0].from) : null;
    const isFutureCancelWindow =
      firstCancelFrom && !Number.isNaN(firstCancelFrom.getTime()) && firstCancelFrom.getTime() > Date.now() + 3600000;
    const isFreeCancellation = String(rate.rateClass || '').toUpperCase() !== 'NRF' && Boolean(isFutureCancelWindow);

    const cancelPolicy =
      Array.isArray(rate.cancellationPolicies) && rate.cancellationPolicies.length > 0
        ? rate.cancellationPolicies
            .map((cp) => `Fee ${cp.amount} ${currency} from ${String(cp.from || '').slice(0, 10)}`)
            .join('; ')
        : rate.rateClass === 'NRF'
          ? 'Non-refundable'
          : 'Cancellation terms provided at CheckRate';

    const boardCode = String(rate.boardCode || 'RO').toUpperCase();
    const boardType = rate.boardName || BOARD_CODE_LABELS[boardCode] || boardCode;
    const rateType = String(rate.rateType || 'BOOKABLE').toUpperCase();
    const dormClass = classifyHotelbedsRoomDormType(room);
    const adultsCount = Number(rate.adults ?? criteria.adults ?? criteria.guests ?? 2);
    const childrenCount = Number(rate.children ?? criteria.children ?? 0);

    return normalizeOfferRecord({
      providerId: this.name,
      providerName: this.displayName,
      providerHotelId: String(providerHotelId),
      offerId: rate.rateKey,
      roomType: room.name || room.code || 'Standard Room',
      roomCategory: dormClass.roomCategory,
      occupancyBasis: dormClass.occupancyBasis,
      boardCode,
      boardType,
      rateType,
      rateVerified,
      checkIn: criteria.checkIn,
      checkOut: criteria.checkOut,
      guestCount: Number(criteria.guests || (adultsCount + childrenCount)),
      adults: adultsCount,
      children: childrenCount,
      roomCount: Number(rate.rooms ?? criteria.rooms) || 1,
      basePrice: base,
      taxes: taxesTotal,
      serviceCharges,
      otherFees,
      totalPrice: total,
      currency: currency || 'INR',
      cancellationPolicy: cancelPolicy,
      isFreeCancellation,
      availabilityStatus:
        rateType === 'BOOKABLE'
          ? 'AVAILABLE'
          : rateType === 'RECHECK'
            ? 'RECHECK_REQUIRED'
            : 'UNAVAILABLE',
      offerTimestamp: new Date().toISOString(),
      outboundUrl: null,
      redirectUnavailableReason:
        'Hotelbeds APItude supplies B2B comparison rates only (no consumer redirect URL supplied by provider).',
      isCached: false,
    });
  }

  normalizeAvailabilityResponse(hotelsPayload = [], contentByCode = new Map(), criteria = {}) {
    return hotelsPayload.map((h) => {
      const code = String(h.code);
      const content = contentByCode.get(code) || {};
      const offers = [];

      for (const room of h.rooms || []) {
        for (const rate of room.rates || []) {
          offers.push(
            this.normalizeRateToOffer(code, h.currency || 'INR', room, rate, criteria, { rateVerified: false })
          );
        }
      }

      const sortedRawImages = Array.isArray(content.images)
        ? [...content.images].sort(
            (a, b) => Number(a.visualOrder ?? a.order ?? 999) - Number(b.visualOrder ?? b.order ?? 999)
          )
        : [];

      const images = sortedRawImages
        .filter((img) => img && img.path)
        .slice(0, 8)
        .map((img) => {
          const isAbs = img.path.startsWith('http');
          const largeUrl = isAbs ? img.path : `https://photos.hotelbeds.com/giata/bigger/${img.path}`;
          return {
            url: largeUrl,
            sizes: isAbs
              ? { large: img.path }
              : {
                  thumbnail: `https://photos.hotelbeds.com/giata/small/${img.path}`,
                  medium: `https://photos.hotelbeds.com/giata/${img.path}`,
                  large: largeUrl,
                  xl: `https://photos.hotelbeds.com/giata/xl/${img.path}`,
                },
            caption: img.type?.description?.content || h.name,
            attribution: 'Hotelbeds / GIATA Media Feed',
          };
        });

      const classification = classifyHotelbedsPropertyType(content, h.name);

      const amenities = Array.isArray(content.facilities)
        ? content.facilities
            .map((f) => f.description?.content)
            .filter(Boolean)
            .slice(0, 15)
        : [];

      const starNum = h.categoryName ? parseFloat(h.categoryName) : NaN;
      const starRating = Number.isFinite(starNum) ? starNum : null;

      return normalizeHotelRecord({
        providerId: this.name,
        providerName: this.displayName,
        providerHotelId: code,
        hotelName: h.name || content.name?.content,
        propertyType: classification.propertyType,
        propertyTypeLabel: classification.propertyTypeLabel,
        accommodationTypeCode: classification.accommodationTypeCode,
        address:
          content.address?.content ||
          [h.zoneName, h.destinationName].filter(Boolean).join(', '),
        city: h.destinationName || String(criteria.destination || '').split(',')[0].trim(),
        state: content.state?.name || null,
        country: content.country?.description?.content || '',
        latitude: h.latitude !== undefined ? Number(h.latitude) : (content.coordinates?.latitude ?? null),
        longitude: h.longitude !== undefined ? Number(h.longitude) : (content.coordinates?.longitude ?? null),
        description: content.description?.content || null,
        amenities,
        images,
        starRating,
        starRatingSource: starRating !== null ? 'Hotelbeds Official Category' : null,
        guestRating: null, // Hotelbeds APItude supplies category stars, not verified guest review averages
        guestRatingSource: null,
        rating: starRating,
        ratingSource: starRating !== null ? 'Hotelbeds Official Category' : null,
        offers,
      });
    });
  }

  async searchHotels(criteria) {
    const headers = this.buildHeaders();
    const resolvedDest = criteria.destinationCode
      ? { code: criteria.destinationCode, source: 'explicit_destination_code' }
      : await this.resolveDestinationCode(criteria.destination);
    const coords = criteria.coordinates;

    if (!resolvedDest?.code && !coords) {
      return [];
    }

    const body = {
      stay: {
        checkIn: criteria.checkIn,
        checkOut: criteria.checkOut,
      },
      occupancies: this.buildOccupanciesPayload(criteria),
      filter: {
        maxHotels: 40,
      },
    };

    // Prefer coordinates when destination covers fragmented coastal zones unless catalog returned an exact match
    if (resolvedDest?.code) {
      body.destination = { code: resolvedDest.code };
    } else if (coords) {
      body.geolocation = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        radius: 25,
        unit: 'km',
      };
    }

    const availRes = await requestWithRetry(
      {
        method: 'POST',
        url: `${this.baseUrl}/hotel-api/1.0/hotels`,
        headers,
        data: body,
      },
      { providerId: this.name, timeoutMs: 12000 }
    );

    const hotels = availRes.data?.hotels?.hotels || [];
    if (hotels.length === 0) return [];

    const codes = hotels.slice(0, 25).map((h) => h.code);
    const contentByCode = await this.fetchContentByCodes(codes);

    return this.normalizeAvailabilityResponse(hotels, contentByCode, criteria);
  }

  async getHotelOffers(providerHotelId, criteria) {
    const hotelCodeNum = Number(providerHotelId);
    if (!Number.isFinite(hotelCodeNum)) {
      return [];
    }

    const body = {
      stay: {
        checkIn: criteria.checkIn,
        checkOut: criteria.checkOut,
      },
      occupancies: this.buildOccupanciesPayload(criteria),
      hotels: {
        hotel: [hotelCodeNum],
      },
    };

    const availRes = await requestWithRetry(
      {
        method: 'POST',
        url: `${this.baseUrl}/hotel-api/1.0/hotels`,
        headers: this.buildHeaders(),
        data: body,
      },
      { providerId: this.name, timeoutMs: 10000 }
    );

    const hotels = availRes.data?.hotels?.hotels || [];
    if (hotels.length === 0) return [];

    const contentByCode = await this.fetchContentByCodes([String(hotelCodeNum)]);
    return this.normalizeAvailabilityResponse(hotels, contentByCode, criteria);
  }

  async revalidateOffer(rateKey) {
    if (!rateKey) {
      throw new ProviderError('Hotelbeds rateKey is required for CheckRate revalidation.', {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        providerId: this.name,
      });
    }

    try {
      const res = await requestWithRetry(
        {
          method: 'POST',
          url: `${this.baseUrl}/hotel-api/1.0/checkrates`,
          headers: this.buildHeaders(),
          data: {
            rooms: [{ rateKey }],
          },
        },
        { providerId: this.name, timeoutMs: 10000 }
      );

      const hotel = res.data?.hotel;
      const room = hotel?.rooms?.[0];
      const rate = room?.rates?.[0];
      if (!hotel || !rate) {
        throw new ProviderError('Hotelbeds rateKey has expired or is no longer bookable.', {
          statusCode: 410,
          code: 'OFFER_EXPIRED',
          providerId: this.name,
        });
      }

      return this.normalizeRateToOffer(
        hotel.code,
        hotel.currency || 'INR',
        room,
        rate,
        {
          checkIn: hotel.checkIn,
          checkOut: hotel.checkOut,
          adults: rate.adults || 2,
          children: rate.children || 0,
          guests: (rate.adults || 2) + (rate.children || 0),
          rooms: rate.rooms || 1,
        },
        { rateVerified: true }
      );
    } catch (err) {
      if (err instanceof ProviderError && (err.statusCode === 400 || err.statusCode === 404)) {
        throw new ProviderError('Hotelbeds offer expired or became unavailable during CheckRates.', {
          statusCode: 410,
          code: 'OFFER_EXPIRED',
          providerId: this.name,
        });
      }
      throw err;
    }
  }
}
