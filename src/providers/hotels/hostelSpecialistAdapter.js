import { HotelProviderInterface } from './hotelProviderInterface.js';
import { env, isPlaceholderCredential } from '../../config/env.js';
import { ProviderError } from './providerError.js';

/**
 * Modular extension point for dedicated hostel & dorm-bed distribution partners
 * (e.g., Hostelworld Affiliate API or authorized regional hostel inventory partners).
 *
 * Strictly contains ZERO fictional hostel records and NEVER invents partner endpoints.
 * Remains inactive unless HOSTEL_SUPPLIER_BASE_URL and HOSTEL_SUPPLIER_API_KEY
 * are supplied with commercial partner access.
 */
export class HostelSpecialistAdapter extends HotelProviderInterface {
  constructor() {
    super('hostel_specialist');
    this.displayName = 'Authorized Hostel Supplier (Dorm Inventory)';
  }

  getCapabilities() {
    return {
      propertyTypes: ['hostel'],
      supportsHostels: true,
      supportsDormBeds: true,
      supportsGenderedDorms: true,
      supportsBedLevelPricing: true,
      supportsRealTimeCheckRate: true,
      suppliesImages: true,
      suppliesOutboundBookingUrl: true,
      notes:
        'Modular extension adapter reserved for dedicated hostel/dorm-bed partner APIs (mixed, female-only, and male-only dormitories with per-bed pricing). Configure HOSTEL_SUPPLIER_BASE_URL and HOSTEL_SUPPLIER_API_KEY once partner onboarding is approved.',
    };
  }

  isConfigured() {
    return (
      !isPlaceholderCredential(env.hostelSpecialist?.baseUrl) &&
      !isPlaceholderCredential(env.hostelSpecialist?.apiKey)
    );
  }

  async verifyCredentials() {
    return {
      operational: false,
      status: this.isConfigured() ? 'partner_connector_pending' : 'not_configured',
      checkedAt: new Date().toISOString(),
      error: this.isConfigured()
        ? 'Dedicated hostel supplier response mapping depends on partner-approved OpenAPI contract.'
        : 'Hostel specialist API credentials are not configured.',
    };
  }

  async searchHotels() {
    throw new ProviderError(
      'Dedicated hostel dorm supplier is not configured. Configure an authorized hostel supplier integration before querying dedicated dorm bed pricing.',
      {
        statusCode: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
        providerId: this.name,
      }
    );
  }
}
