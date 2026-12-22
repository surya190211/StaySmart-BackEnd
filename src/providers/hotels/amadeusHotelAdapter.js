import { HotelProviderInterface } from './hotelProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { requestWithRetry } from './httpClient.js';
import { ProviderError } from './providerError.js';
import { normalizeHotelRecord, normalizeOfferRecord } from '../../services/hotelNormalization.js';

const CITY_IATA_MAP = {
  jaipur: 'JAI',
  udaipur: 'UDR',
  jodhpur: 'JDH',
  delhi: 'DEL',
  'new delhi': 'DEL',
  mumbai: 'BOM',
  goa: 'GOI',
  panaji: 'GOI',
  bengaluru: 'BLR',
  bangalore: 'BLR',
  hyderabad: 'HYD',
  chennai: 'MAA',
  agra: 'AGR',
  varanasi: 'VNS',
  manali: 'KUU',
  shimla: 'SLV',
  kochi: 'COK',
  cochin: 'COK',
  rishikesh: 'DED',
  lisbon: 'LIS',
  kyoto: 'OSA',
  osaka: 'OSA',
  amalfi: 'NAP',
  zermatt: 'ZRH',
  oaxaca: 'OAX',
};

export class AmadeusHotelAdapter extends HotelProviderInterface {
  constructor() {
    super('amadeus');
    this.displayName = 'Amadeus Hotel API';
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  get baseUrl() {
    return env.amadeus.env === 'production'
      ? 'https://api.amadeus.com'
      : 'https://test.api.amadeus.com';
  }

  getCapabilities() {
    return {
      propertyTypes: ['hotel', 'resort'],
      supportsHostels: false,
      supportsDormBeds: false,
      supportsRealTimeCheckRate: true,
      suppliesImages: false,
      suppliesOutboundBookingUrl: false,
      supportsPublicRedirectUrl: false,
      environment: env.amadeus.env,
      notes: 'Amadeus Self-Service v3 supports verified hotel offers and real-time offer re-pricing, without property photographs or dedicated hostel dorm beds.',
    };
  }

  isConfigured() {
    return (
      !isPlaceholderCredential(env.amadeus.clientId) &&
      !isPlaceholderCredential(env.amadeus.clientSecret)
    );
  }

  async verifyCredentials() {
    if (!this.isConfigured()) {
      return {
        operational: false,
        status: env.amadeus.clientId || env.amadeus.clientSecret ? 'invalid_placeholder' : 'missing_credentials',
        environment: env.amadeus.env,
        checkedAt: new Date().toISOString(),
      };
    }
    try {
      await this.authenticate();
      return {
        operational: true,
        status: 'operational',
        environment: env.amadeus.env,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        operational: false,
        status: err.code === 'PROVIDER_AUTH_FAILED' ? 'auth_failed' : 'unreachable',
        environment: env.amadeus.env,
        checkedAt: new Date().toISOString(),
        error: err.message,
      };
    }
  }

  async authenticate() {
    if (!this.isConfigured()) {
      throw new ProviderError('Amadeus API credentials (AMADEUS_CLIENT_ID, AMADEUS_CLIENT_SECRET) are not configured.', {
        statusCode: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
        providerId: this.name,
      });
    }

    if (this.token && Date.now() < this.tokenExpiresAt) {
      return this.token;
    }

    const params = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.amadeus.clientId,
      client_secret: env.amadeus.clientSecret,
    });

    const response = await requestWithRetry(
      {
        method: 'POST',
        url: `${this.baseUrl}/v1/security/oauth2/token`,
        data: params.toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      },
      { providerId: this.name, maxRetries: 1, timeoutMs: 8000 }
    );

    this.token = response.data.access_token;
    this.tokenExpiresAt = Date.now() + Math.max(60, (response.data.expires_in || 1799) - 60) * 1000;
    return this.token;
  }

  resolveCityCode(destination = '') {
    const cityToken = destination.split(',')[0].trim().toLowerCase();
    if (CITY_IATA_MAP[cityToken]) return CITY_IATA_MAP[cityToken];
    if (/^[a-z]{3}$/.test(cityToken)) return cityToken.toUpperCase();
    return null;
  }

  normalizeSearchResponse(rawHotelsByCity = [], rawOffers = [], criteria) {
    const metaById = new Map(rawHotelsByCity.map((h) => [h.hotelId, h]));
    const offersByHotel = new Map();

    for (const entry of rawOffers) {
      const hId = entry.hotel?.hotelId;
      if (!hId) continue;
      if (!metaById.has(hId)) metaById.set(hId, entry.hotel);

      const mappedOffers = (entry.offers || []).map((offer) => {
        const total = Number(offer.price?.total ?? 0);
        const base = Number(offer.price?.base ?? total);
        const taxes = Math.max(0, Number((total - base).toFixed(2)));
        const cancelDesc =
          offer.policies?.cancellations?.[0]?.description?.text ||
          (offer.policies?.cancellation?.type === 'FULL_STAY'
            ? 'Non-refundable'
            : 'Check provider cancellation policy');

        return normalizeOfferRecord({
          providerId: this.name,
          providerName: this.displayName,
          providerHotelId: hId,
          offerId: offer.id,
          roomType: offer.room?.typeEstimated?.category || offer.room?.description?.text || 'Standard Room',
          boardCode: offer.boardType || 'RO',
          boardType: offer.boardType || 'Room Only',
          rateType: 'BOOKABLE',
          checkIn: offer.checkInDate || criteria.checkIn,
          checkOut: offer.checkOutDate || criteria.checkOut,
          guestCount: criteria.guests,
          roomCount: criteria.rooms,
          basePrice: base,
          taxes,
          totalPrice: total,
          currency: offer.price?.currency || 'INR',
          cancellationPolicy: cancelDesc,
          availabilityStatus: entry.available === false ? 'UNAVAILABLE' : 'AVAILABLE',
          offerTimestamp: new Date().toISOString(),
          apiRevalidationUrl: offer.self || null,
          outboundUrl: null,
          redirectUnavailableReason:
            'Amadeus Self-Service v3 supplies server-side fulfillment endpoints, not consumer booking redirect URLs.',
          isCached: false,
        });
      });

      offersByHotel.set(hId, mappedOffers);
    }

    const results = [];
    for (const [hId, offers] of offersByHotel.entries()) {
      const meta = metaById.get(hId);
      if (!meta || offers.length === 0) continue;

      const addrLines = Array.isArray(meta.address?.lines) ? meta.address.lines.join(', ') : '';
      const cityName = meta.address?.cityName || criteria.destination.split(',')[0].trim();

      results.push(
        normalizeHotelRecord({
          providerId: this.name,
          providerName: this.displayName,
          providerHotelId: hId,
          hotelName: meta.name,
          propertyType: 'hotel',
          propertyTypeLabel: 'Hotel',
          address: [addrLines, cityName, meta.address?.postalCode].filter(Boolean).join(', '),
          city: cityName,
          state: meta.address?.stateCode || null,
          country: meta.address?.countryCode || 'IN',
          latitude: meta.geoCode?.latitude ?? meta.latitude ?? null,
          longitude: meta.geoCode?.longitude ?? meta.longitude ?? null,
          description: offers[0]?.roomType ? `Verified Amadeus property inventory (${meta.chainCode || 'Independent'}).` : null,
          amenities: Array.isArray(meta.amenities) ? meta.amenities : [],
          images: [], // Amadeus v3 Self-Service Hotel Offers does not provide licensed property photographs
          rating: typeof meta.rating === 'number' ? meta.rating : null,
          ratingSource: typeof meta.rating === 'number' ? 'Amadeus Hotel Rating' : null,
          offers,
        })
      );
    }

    return results;
  }

  async searchHotels(criteria) {
    const token = await this.authenticate();
    const cityCode = this.resolveCityCode(criteria.destination);

    if (!cityCode) {
      return [];
    }

    const hotelsRes = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/v1/reference-data/locations/hotels/by-city`,
        headers: { Authorization: `Bearer ${token}` },
        params: { cityCode, radius: 15, radiusUnit: 'KM', hotelSource: 'ALL' },
      },
      { providerId: this.name }
    );

    const rawHotels = hotelsRes.data?.data || [];
    if (rawHotels.length === 0) return [];

    const hotelIds = rawHotels
      .slice(0, 20)
      .map((h) => h.hotelId)
      .join(',');

    const offersRes = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/v3/shopping/hotel-offers`,
        headers: { Authorization: `Bearer ${token}` },
        params: {
          hotelIds,
          adults: criteria.guests || 2,
          roomQuantity: criteria.rooms || 1,
          checkInDate: criteria.checkIn,
          checkOutDate: criteria.checkOut,
          currency: 'INR',
          bestRateOnly: false,
        },
      },
      { providerId: this.name, timeoutMs: 10000 }
    );

    return this.normalizeSearchResponse(rawHotels, offersRes.data?.data || [], criteria);
  }

  async getHotelOffers(providerHotelId, criteria) {
    const token = await this.authenticate();

    const offersRes = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/v3/shopping/hotel-offers`,
        headers: { Authorization: `Bearer ${token}` },
        params: {
          hotelIds: providerHotelId,
          adults: criteria.guests || 2,
          roomQuantity: criteria.rooms || 1,
          checkInDate: criteria.checkIn,
          checkOutDate: criteria.checkOut,
          currency: 'INR',
          bestRateOnly: false,
        },
      },
      { providerId: this.name, timeoutMs: 10000 }
    );

    return this.normalizeSearchResponse([], offersRes.data?.data || [], criteria);
  }

  async revalidateOffer(offerId) {
    const token = await this.authenticate();
    try {
      const res = await requestWithRetry(
        {
          method: 'GET',
          url: `${this.baseUrl}/v3/shopping/hotel-offers/${encodeURIComponent(offerId)}`,
          headers: { Authorization: `Bearer ${token}` },
        },
        { providerId: this.name }
      );
      const entry = res.data?.data;
      const offer = entry?.offers?.[0];
      if (!offer) {
        throw new ProviderError('Offer has expired or is no longer available.', {
          statusCode: 410,
          code: 'OFFER_EXPIRED',
          providerId: this.name,
        });
      }
      return normalizeOfferRecord({
        providerId: this.name,
        providerName: this.displayName,
        providerHotelId: entry.hotel?.hotelId,
        offerId: offer.id,
        roomType: offer.room?.description?.text || 'Standard Room',
        checkIn: offer.checkInDate,
        checkOut: offer.checkOutDate,
        guestCount: offer.guests?.adults || 2,
        roomCount: 1,
        basePrice: Number(offer.price?.base ?? offer.price?.total ?? 0),
        taxes: Math.max(0, Number(offer.price?.total ?? 0) - Number(offer.price?.base ?? offer.price?.total ?? 0)),
        totalPrice: Number(offer.price?.total ?? 0),
        currency: offer.price?.currency || 'INR',
        cancellationPolicy: offer.policies?.cancellations?.[0]?.description?.text || 'See provider terms',
        availabilityStatus: 'AVAILABLE',
        offerTimestamp: new Date().toISOString(),
        apiRevalidationUrl: offer.self || null,
        outboundUrl: null,
        redirectUnavailableReason:
          'Amadeus Self-Service v3 supplies server-side fulfillment endpoints, not consumer booking redirect URLs.',
        isCached: false,
      });
    } catch (err) {
      if (err.statusCode === 400 || err.statusCode === 404) {
        throw new ProviderError('Offer expired or unavailable during revalidation.', {
          statusCode: 410,
          code: 'OFFER_EXPIRED',
          providerId: this.name,
        });
      }
      throw err;
    }
  }
}
