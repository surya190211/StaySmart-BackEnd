export class HotelProviderInterface {
  constructor(name) {
    this.name = name;
  }

  getCapabilities() {
    return {
      propertyTypes: ['hotel'],
      supportsHostels: false,
      supportsDormBeds: false,
      supportsRealTimeCheckRate: false,
      suppliesImages: false,
      suppliesOutboundBookingUrl: false,
      notes: '',
    };
  }

  isConfigured() {
    return false;
  }

  async verifyCredentials() {
    return {
      operational: false,
      status: this.isConfigured() ? 'unverified' : 'not_configured',
      checkedAt: new Date().toISOString(),
    };
  }

  async searchHotels(_criteria) {
    throw new Error('searchHotels must be implemented by provider');
  }

  async getHotelOffers(_hotelId, _options) {
    throw new Error('getHotelOffers must be implemented by provider');
  }

  async revalidateOffer(_offerId) {
    throw new Error('revalidateOffer must be implemented by provider');
  }

  async getDestinations() {
    throw new Error('getDestinations must be implemented by provider');
  }
}
