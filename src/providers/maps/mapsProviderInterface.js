export class MapsProviderInterface {
  constructor(name) {
    this.name = name;
  }

  async autocompleteDestinations(_query) {
    throw new Error('autocompleteDestinations must be implemented');
  }

  async geocodeDestination(_place) {
    throw new Error('geocodeDestination must be implemented');
  }

  async getNearbyPlaces(_options) {
    throw new Error('getNearbyPlaces must be implemented');
  }
}
