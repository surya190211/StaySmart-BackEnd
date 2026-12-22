import crypto from 'node:crypto';
import { HotelProviderInterface } from './hotelProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { requestWithRetry } from './httpClient.js';
import { ProviderError } from './providerError.js';
import { normalizeHotelRecord, normalizeOfferRecord } from '../../services/hotelNormalization.js';

export class ExpediaRapidAdapter extends HotelProviderInterface {
  constructor() {
    super('expedia_rapid');
    this.displayName = 'Expedia Rapid API';
  }

  get baseUrl() {
    return env.expedia.env === 'production'
      ? 'https://api.ean.com/v3'
      : 'https://test.ean.com/v3';
  }

  getCapabilities() {
    return {
      propertyTypes: ['hotel', 'hostel', 'resort', 'apartment', 'guesthouse'],
      supportsHostels: true,
      supportsDormBeds: false,
      supportsRealTimeCheckRate: true,
      suppliesImages: true,
      suppliesOutboundBookingUrl: false,
      supportsPublicRedirectUrl: false,
      environment: env.expedia.env,
      notes: 'Expedia Rapid v3 requires B2B commercial onboarding and pre-mapped property IDs; standard availability returns room-level rates without dedicated per-bed dorm inventory, and consumer redirect requires Expedia Travel Redirect API Links.WebSearchResult.Href.',
    };
  }

  isConfigured() {
    return (
      !isPlaceholderCredential(env.expedia.apiKey) &&
      !isPlaceholderCredential(env.expedia.apiSecret)
    );
  }

  buildHeaders() {
    if (!this.isConfigured()) {
      throw new ProviderError('Expedia Rapid API credentials (EXPEDIA_API_KEY, EXPEDIA_API_SECRET) are not configured.', {
        statusCode: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
        providerId: this.name,
      });
    }
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHash('sha512')
      .update(`${env.expedia.apiKey}${env.expedia.apiSecret}${timestamp}`)
      .digest('hex');

    return {
      Authorization: `EAN apikey=${env.expedia.apiKey},signature=${signature},timestamp=${timestamp}`,
      Accept: 'application/json',
      'Accept-Encoding': 'gzip',
    };
  }

  normalizeAvailabilityResponse(properties = [], contentMap = {}, criteria) {
    return properties.map((prop) => {
      const propId = String(prop.property_id);
      const content = contentMap[propId] || {};
      const offers = [];

      for (const room of prop.rooms || []) {
        for (const rate of room.rates || []) {
          const inclusive = rate.occupancy_pricing?.[String(criteria.guests || 2)]?.totals?.inclusive?.request_currency;
          const exclusive = rate.occupancy_pricing?.[String(criteria.guests || 2)]?.totals?.exclusive?.request_currency;
          const total = Number(inclusive?.value || 0);
          const base = Number(exclusive?.value || total);
          const taxes = Math.max(0, Number((total - base).toFixed(2)));
          const currency = inclusive?.currency || 'INR';

          offers.push(
            normalizeOfferRecord({
              providerId: this.name,
              providerName: this.displayName,
              providerHotelId: propId,
              offerId: rate.id,
              roomType: room.room_name || 'Standard Room',
              boardCode: rate.amenities?.['2102'] ? 'BB' : 'RO',
              boardType: rate.amenities?.['2102']?.name || 'Room Only',
              rateType: 'BOOKABLE',
              checkIn: criteria.checkIn,
              checkOut: criteria.checkOut,
              guestCount: criteria.guests,
              roomCount: criteria.rooms,
              basePrice: base,
              taxes,
              totalPrice: total,
              currency,
              cancellationPolicy: rate.refundable ? 'Refundable per Expedia terms' : 'Non-refundable',
              availabilityStatus: rate.available_rooms > 0 ? 'AVAILABLE' : 'UNAVAILABLE',
              offerTimestamp: new Date().toISOString(),
              apiRevalidationUrl: rate.links?.price_check?.href || null,
              outboundUrl: rate.links?.web_checkout?.href || null,
              redirectUnavailableReason: rate.links?.web_checkout?.href
                ? null
                : 'Expedia Rapid v3 requires partner API checkout or Expedia Travel Redirect API.',
              isCached: false,
            })
          );
        }
      }

      const images = Array.isArray(content.images)
        ? content.images.slice(0, 6).map((img) => ({
            url: img.links?.['1000px']?.href || img.links?.['350px']?.href,
            caption: img.caption || content.name,
            attribution: 'Expedia Rapid Media Feed',
          }))
        : [];

      return normalizeHotelRecord({
        providerId: this.name,
        providerName: this.displayName,
        providerHotelId: propId,
        hotelName: content.name || `Expedia Property ${propId}`,
        address: [content.address?.line_1, content.address?.city, content.address?.postal_code]
          .filter(Boolean)
          .join(', '),
        city: content.address?.city || criteria.destination.split(',')[0].trim(),
        state: content.address?.state_province_name || null,
        country: content.address?.country_code || '',
        latitude: content.location?.coordinates?.latitude ?? null,
        longitude: content.location?.coordinates?.longitude ?? null,
        description: content.descriptions?.location || content.descriptions?.amenities || null,
        amenities: content.amenities ? Object.values(content.amenities).map((a) => a.name).slice(0, 12) : [],
        images,
        rating: content.ratings?.guest?.overall
          ? Number(content.ratings.guest.overall)
          : content.ratings?.property?.rating
            ? Number(content.ratings.property.rating)
            : null,
        ratingSource: content.ratings?.guest?.overall
          ? 'Expedia Guest Reviews'
          : content.ratings?.property?.type || 'Expedia Property Rating',
        starRating: content.ratings?.property?.rating ? Number(content.ratings.property.rating) : null,
        starRatingSource: content.ratings?.property?.rating ? 'Expedia Property Rating' : null,
        guestRating: content.ratings?.guest?.overall ? Number(content.ratings.guest.overall) : null,
        guestRatingSource: content.ratings?.guest?.overall ? 'Expedia Guest Reviews' : null,
        reviewCount: typeof content.ratings?.guest?.count === 'number' ? content.ratings.guest.count : null,
        offers,
      });
    });
  }

  async searchHotels(criteria) {
    if (!criteria.propertyIds || criteria.propertyIds.length === 0) {
      return [];
    }

    const headers = this.buildHeaders();
    const params = new URLSearchParams({
      checkin: criteria.checkIn,
      checkout: criteria.checkOut,
      currency: 'INR',
      language: 'en-IN',
      country_code: 'IN',
      occupancy: String(criteria.guests || 2),
      sales_channel: 'website',
      sales_environment: 'hotel_only',
      rate_plan_count: '2',
    });

    for (const id of criteria.propertyIds.slice(0, 20)) {
      params.append('property_id', id);
    }

    const availRes = await requestWithRetry(
      {
        method: 'GET',
        url: `${this.baseUrl}/properties/availability?${params.toString()}`,
        headers,
      },
      { providerId: this.name, timeoutMs: 10000 }
    );

    const properties = Array.isArray(availRes.data) ? availRes.data : [];
    if (properties.length === 0) return [];

    let contentMap = {};
    try {
      const contentParams = new URLSearchParams({ language: 'en-IN' });
      for (const p of properties.slice(0, 20)) {
        contentParams.append('property_id', p.property_id);
      }
      const contentRes = await requestWithRetry(
        {
          method: 'GET',
          url: `${this.baseUrl}/properties/content?${contentParams.toString()}`,
          headers: this.buildHeaders(),
        },
        { providerId: this.name }
      );
      contentMap = contentRes.data || {};
    } catch {
      contentMap = {};
    }

    return this.normalizeAvailabilityResponse(properties, contentMap, criteria);
  }
}
