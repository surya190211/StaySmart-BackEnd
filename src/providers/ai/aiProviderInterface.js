export class AIProviderInterface {
  constructor(name) {
    this.name = name;
  }

  async parseNaturalLanguageSearch(_query) {
    throw new Error('parseNaturalLanguageSearch must be implemented');
  }

  async rankAndExplainHotels(_prompt, _candidates) {
    throw new Error('rankAndExplainHotels must be implemented');
  }

  async answerTravelQuestion(_payload) {
    throw new Error('answerTravelQuestion must be implemented');
  }
}
