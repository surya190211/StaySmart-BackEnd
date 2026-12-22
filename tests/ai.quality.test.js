import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import axios from 'axios';
import { env } from '../src/config/env.js';
import { aiService } from '../src/ai/aiService.js';
import {
  getAiCapabilities,
  recordLlmRuntimeStatus,
  verifyActiveLlmConnection,
} from '../src/ai/aiProvider.js';
import { validateAiRecommendations, validateConversationalReply } from '../src/ai/responseValidator.js';
import { normalizeHotelRecord, normalizeOfferRecord } from '../src/services/hotelNormalization.js';
import { clearSearchCache } from '../src/services/searchCache.js';
import {
  assertCircuitClosed,
  resetProviderCircuits,
  recordProviderFailure,
} from '../src/providers/hotels/httpClient.js';
import { createApp } from '../src/app.js';

function buildVerifiedSampleAdapters(mode = 'populated') {
  return [
    {
      name: 'hotelbeds',
      providerId: 'hotelbeds',
      displayName: 'Hotelbeds APItude',
      isConfigured: () => true,
      getCapabilities: () => ({
        supportsDormBeds: true,
        supportsDirectBookingRedirect: false,
      }),
      searchHotels: async (params) => {
        assertCircuitClosed('hotelbeds');
        if (mode === 'empty') return [];
        const checkIn = params.checkIn || '2027-01-10';
        const checkOut = params.checkOut || '2027-01-13';
        const city = (params.destination || 'Jaipur').split(',')[0].trim();

        const hotels = [
          normalizeHotelRecord({
            providerId: 'hotelbeds',
            providerHotelId: 'HB-101',
            hotelName: `Heritage Haveli ${city}`,
            city,
            state: 'Rajasthan',
            country: 'India',
            latitude: 26.9124,
            longitude: 75.7873,
            propertyType: 'hotel',
            propertyTypeLabel: 'Hotel',
            starRating: 4,
            guestRating: 8.8,
            guestRatingScale: 10,
            guestRatingSource: 'Verified Partner Reviews',
            distanceFromCenterKm: 1.2,
            amenities: ['Free Wi-Fi', 'Breakfast Included', 'Air Conditioning', 'Family Rooms'],
            offers: [
              normalizeOfferRecord({
                providerId: 'hotelbeds',
                providerHotelId: 'HB-101',
                offerId: 'OFR-101',
                roomType: 'Deluxe Family Room',
                boardCode: 'BB',
                boardType: 'Bed & Breakfast',
                checkIn,
                checkOut,
                guestCount: params.guests || 2,
                roomCount: params.rooms || 1,
                basePrice: 4600,
                taxes: 552,
                totalPrice: 5152,
                currency: 'INR',
                cancellationPolicy: 'Free cancellation until 48 hours before check-in',
                hasFreeCancellation: true,
                availabilityStatus: 'AVAILABLE',
                redirectEligible: false,
              }),
            ],
          }),
          normalizeHotelRecord({
            providerId: 'hotelbeds',
            providerHotelId: 'HB-102',
            hotelName: `Central Courtyard Stay ${city}`,
            city,
            state: 'Rajasthan',
            country: 'India',
            latitude: 26.915,
            longitude: 75.805,
            propertyType: 'hotel',
            propertyTypeLabel: 'Hotel',
            starRating: 3,
            guestRating: 8.2,
            guestRatingScale: 10,
            guestRatingSource: 'Verified Partner Reviews',
            distanceFromCenterKm: 0.4,
            amenities: ['Free Wi-Fi', 'Swimming Pool', '24-Hour Front Desk'],
            offers: [
              normalizeOfferRecord({
                providerId: 'hotelbeds',
                providerHotelId: 'HB-102',
                offerId: 'OFR-102',
                roomType: 'Standard Double Room',
                boardCode: 'RO',
                boardType: 'Room Only',
                checkIn,
                checkOut,
                guestCount: params.guests || 2,
                roomCount: params.rooms || 1,
                basePrice: 4100,
                taxes: 492,
                totalPrice: 4592,
                currency: 'INR',
                cancellationPolicy: 'Non-refundable promotional rate',
                hasFreeCancellation: false,
                availabilityStatus: 'AVAILABLE',
                redirectEligible: false,
              }),
            ],
          }),
          normalizeHotelRecord({
            providerId: 'hotelbeds',
            providerHotelId: 'HB-103',
            hotelName: `Banyan Hostel ${city}`,
            city,
            state: 'Rajasthan',
            country: 'India',
            latitude: 26.92,
            longitude: 75.82,
            propertyType: 'hostel',
            propertyTypeLabel: 'Hostel',
            starRating: 2,
            guestRating: 8.5,
            guestRatingScale: 10,
            guestRatingSource: 'Verified Partner Reviews',
            distanceFromCenterKm: 2.1,
            amenities: ['Free Wi-Fi', 'Lockers', 'Shared Kitchen'],
            offers: [
              normalizeOfferRecord({
                providerId: 'hotelbeds',
                providerHotelId: 'HB-103',
                offerId: 'OFR-103',
                roomType: '6-Bed Mixed Dorm',
                roomCategory: 'mixed_dorm',
                occupancyBasis: 'per_bed',
                checkIn,
                checkOut,
                guestCount: params.guests || 2,
                roomCount: params.rooms || 1,
                basePrice: 2100,
                taxes: 252,
                totalPrice: 2352,
                currency: 'INR',
                cancellationPolicy: 'Free cancellation until 24 hours before check-in',
                hasFreeCancellation: true,
                availabilityStatus: 'AVAILABLE',
                redirectEligible: false,
              }),
            ],
          }),
        ];

        return hotels;
      },
    },
  ];
}

let savedEnv;
const originalAxiosPost = axios.post;
const originalAxiosGet = axios.get;

test.beforeEach(() => {
  savedEnv = {
    aiProvider: env.aiProvider,
    geminiApiKey: env.geminiApiKey,
    openaiApiKey: env.openaiApiKey,
    geminiModel: env.geminiModel,
    openaiModel: env.openaiModel,
    databaseUrl: env.databaseUrl,
    hotelProviders: [...env.hotelProviders],
    hbKey: env.hotelbeds.apiKey,
    hbSecret: env.hotelbeds.apiSecret,
  };
  env.databaseUrl = '';
  env.aiProvider = 'none';
  env.geminiApiKey = '';
  env.openaiApiKey = '';
  env.hotelProviders = [];
  env.hotelbeds.apiKey = '';
  env.hotelbeds.apiSecret = '';
  clearSearchCache();
  resetProviderCircuits();
  recordLlmRuntimeStatus('not_verified');
  axios.post = originalAxiosPost;
  axios.get = originalAxiosGet;
});

test.afterEach(() => {
  axios.post = originalAxiosPost;
  axios.get = originalAxiosGet;
  env.aiProvider = savedEnv.aiProvider;
  env.geminiApiKey = savedEnv.geminiApiKey;
  env.openaiApiKey = savedEnv.openaiApiKey;
  env.geminiModel = savedEnv.geminiModel;
  env.openaiModel = savedEnv.openaiModel;
  env.databaseUrl = savedEnv.databaseUrl;
  env.hotelProviders = savedEnv.hotelProviders;
  env.hotelbeds.apiKey = savedEnv.hbKey;
  env.hotelbeds.apiSecret = savedEnv.hbSecret;
  clearSearchCache();
  resetProviderCircuits();
  recordLlmRuntimeStatus('not_verified');
});

test('Phase 5 Step 3 QA Benchmark (>=15 AI scenarios, zero fabrication, latency, fallback & persistence)', async () => {
  const customAdapters = buildVerifiedSampleAdapters('populated');
  const metrics = {
    totalScenarios: 0,
    intentPassed: 0,
    groundingFailures: 0,
    fallbackCount: 0,
    llmAttemptedCount: 0,
    llmSuccessCount: 0,
    latenciesMs: [],
  };

  // Scenario 1: Basic destination search
  const s1 = await aiService.chatAssistant(
    { message: 'Find hotels in Jaipur for 3 nights' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(s1.latencyMs);
  assert.equal(s1.extractedRequirements.destination, 'Jaipur, Rajasthan, India');
  assert.ok(s1.hotels.length >= 2);
  if (String(s1.extractedRequirements.destination).includes('Jaipur')) metrics.intentPassed += 1;
  if (!s1.conversationalValidation.passed) metrics.groundingFailures += 1;

  // Scenario 2: Budget search
  const s2 = await aiService.chatAssistant(
    { message: 'Find a hotel in Jaipur under ₹3,000 per night with breakfast' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(s2.latencyMs);
  assert.equal(s2.extractedRequirements.maxNightlyBudgetInr, 3000);
  assert.equal(s2.extractedRequirements.mealPlan, 'BB');
  assert.ok(s2.recommendations.length >= 1);
  if (s2.extractedRequirements.maxNightlyBudgetInr === 3000) metrics.intentPassed += 1;

  // Scenario 3: Family + children travel
  const s3 = await aiService.chatAssistant(
    { message: 'I am travelling with my family and two children to Jaipur' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(s3.latencyMs);
  assert.equal(s3.extractedRequirements.children, 2);
  assert.equal(s3.extractedRequirements.intent, 'family');
  if (s3.extractedRequirements.children === 2) metrics.intentPassed += 1;

  // Scenario 4: Hostel search near beach
  const s4 = await aiService.chatAssistant(
    { message: 'I need a hostel in Goa near the beach' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(s4.latencyMs);
  assert.equal(s4.extractedRequirements.destination, 'Goa, India');
  assert.equal(s4.extractedRequirements.propertyType, 'hostel');
  assert.equal(s4.extractedRequirements.stayType, 'Hostels');
  assert.equal(s4.extractedRequirements.landmark, 'beach');
  assert.ok(s4.hotels.every((h) => h.propertyType === 'hostel'));
  if (s4.extractedRequirements.propertyType === 'hostel') metrics.intentPassed += 1;

  // Scenario 5: Multi-turn refinements ("Make it cheaper", "Closer to city centre", "any budget")
  const m1 = await aiService.chatAssistant(
    { message: 'Find a hotel in Jaipur under ₹3,000 per night' },
    { customAdapters }
  );
  const m2 = await aiService.chatAssistant(
    { message: 'Make it cheaper', conversationId: m1.conversationId },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(m2.latencyMs);
  assert.equal(m2.extractedRequirements.destination, 'Jaipur, Rajasthan, India');
  assert.equal(m2.extractedRequirements.maxNightlyBudgetInr, 2400);
  assert.equal(m2.extractedRequirements.sortBy, 'price_asc');

  const m3 = await aiService.chatAssistant(
    { message: 'Show me something closer to the city centre', conversationId: m1.conversationId },
    { customAdapters }
  );
  assert.equal(m3.extractedRequirements.destination, 'Jaipur, Rajasthan, India');
  assert.equal(m3.extractedRequirements.sortBy, 'distance_asc');
  assert.equal(m3.extractedRequirements.landmark, 'city center');

  const m4 = await aiService.chatAssistant(
    { message: 'Actually show any budget options', conversationId: m1.conversationId },
    { customAdapters }
  );
  assert.equal(m4.extractedRequirements.maxNightlyBudgetInr, null);
  metrics.intentPassed += 1;

  // Scenario 6: Price comparison & "What is the difference between these two hotels?"
  const cmp1 = await aiService.chatAssistant(
    { message: 'Compare the best three hotels in Jaipur' },
    { customAdapters }
  );
  const cmp2 = await aiService.chatAssistant(
    {
      message: 'What is the difference between these two hotels?',
      conversationId: cmp1.conversationId,
    },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(cmp2.latencyMs);
  assert.equal(cmp2.intent, 'compare');
  assert.equal(cmp2.comparisonMatrix.length, 2);
  assert.match(cmp2.reply, /difference between top 2|same verified total/i);
  const pairwiseCheck = validateConversationalReply(cmp2.reply, {
    verifiedHotels: cmp2.hotels,
    extracted: cmp2.extractedRequirements,
    fallbackSummary: cmp2.reply,
  });
  assert.equal(pairwiseCheck.validation.passed, true);
  metrics.intentPassed += 1;

  // Scenario 7: Amenity follow-up question ("Does this hotel have a swimming pool?") without erasing the hotel
  const am1 = await aiService.chatAssistant(
    { message: 'Find hotels in Jaipur under ₹3,000 per night with breakfast' },
    { customAdapters }
  );
  const am2 = await aiService.chatAssistant(
    { message: 'Does this hotel have a swimming pool?', conversationId: am1.conversationId },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(am2.latencyMs);
  assert.equal(am2.intent, 'amenity_question');
  assert.match(am2.reply, /Not listed in verified provider data.*pool/i);
  metrics.intentPassed += 1;

  // Scenario 8: Cancellation policy follow-up question ("Does this hotel have free cancellation?")
  const pol = await aiService.chatAssistant(
    { message: 'Does this hotel have free cancellation?', conversationId: am1.conversationId },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(pol.latencyMs);
  assert.equal(pol.intent, 'policy_question');
  assert.match(pol.reply, /Free cancellation until 48 hours/i);
  metrics.intentPassed += 1;

  // Scenario 9: Missing destination asks clarifying question instead of guessing
  const missingDest = await aiService.chatAssistant(
    { message: 'I want something under ₹2,500 per night' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(missingDest.latencyMs);
  assert.match(missingDest.reply, /Tell me which destination/i);
  assert.equal(missingDest.hotels.length, 0);
  metrics.intentPassed += 1;

  // Scenario 10: Missing inventory (0 results -> zero hallucination)
  const emptyInv = await aiService.chatAssistant(
    { message: 'Find a hotel in Jaipur' },
    { customAdapters: buildVerifiedSampleAdapters('empty') }
  );
  metrics.totalScenarios += 1;
  assert.equal(emptyInv.hotels.length, 0);
  assert.equal(emptyInv.recommendations.length, 0);
  assert.match(emptyInv.reply, /found 0 matching properties/i);
  metrics.intentPassed += 1;

  // Scenario 11: Provider circuit open -> honest inventory failure + deterministic fallback separation
  recordProviderFailure('hotelbeds', new Error('upstream down'), { statusCode: 503 });
  recordProviderFailure('hotelbeds', new Error('upstream down'), { statusCode: 503 });
  recordProviderFailure('hotelbeds', new Error('upstream down'), { statusCode: 503 });
  const circuitRes = await aiService.chatAssistant(
    { message: 'Find a hotel in Jaipur under ₹3,000' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  assert.equal(circuitRes.providerError?.code, 'CIRCUIT_OPEN');
  assert.equal(circuitRes.hotels.length, 0);
  resetProviderCircuits();
  clearSearchCache();
  metrics.intentPassed += 1;

  // Scenario 12: Cross-user conversation isolation (403 on other user GET /conversations/:id)
  const app = createApp();
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, resolve));
  const port = srv.address().port;
  try {
    const regA = await fetch(`http://127.0.0.1:${port}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'User Alpha',
        email: `alpha-${Date.now()}@example.com`,
        password: 'StrongPassword#123',
        phoneNumber: '+919876543210',
      }),
    });
    const regB = await fetch(`http://127.0.0.1:${port}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'User Beta',
        email: `beta-${Date.now()}@example.com`,
        password: 'StrongPassword#123',
        phoneNumber: '+919876543211',
      }),
    });
    const userA = (await regA.json()).token;
    const userB = (await regB.json()).token;

    const createdRes = await fetch(`http://127.0.0.1:${port}/api/v1/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA}`,
      },
      body: JSON.stringify({ message: 'Find hotels in Udaipur' }),
    });
    const createdJson = await createdRes.json();
    assert.equal(createdRes.status, 200);

    const forbiddenRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/ai/conversations/${createdJson.conversationId}`,
      { headers: { Authorization: `Bearer ${userB}` } }
    );
    assert.equal(forbiddenRes.status, 403);

    // Also verify persistent snapshot retrieval across fresh conversation lookup for owner
    const ownerRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/ai/conversations/${createdJson.conversationId}`,
      { headers: { Authorization: `Bearer ${userA}` } }
    );
    const ownerJson = await ownerRes.json();
    assert.equal(ownerRes.status, 200);
    assert.equal(ownerJson.messages.length, 2);
    assert.equal(ownerJson.state.destination, 'Udaipur, Rajasthan, India');
    metrics.totalScenarios += 1;
    metrics.intentPassed += 1;
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }

  // Scenario 13: Capabilities accurately reflect deterministic fallback when keys missing
  const capsFallback = getAiCapabilities();
  assert.equal(capsFallback.llmState, 'deterministic_fallback');
  assert.equal(capsFallback.isFallback, true);
  metrics.totalScenarios += 1;
  metrics.intentPassed += 1;

  // Scenario 14: Gemini 401 Auth Failure (no retry) -> graceful fallback + LLM_AUTH_FAILED status
  env.aiProvider = 'gemini';
  env.geminiApiKey = 'AIzaSyMockedInvalidKeyForUnitTest12345';
  let callCount401 = 0;
  axios.post = async () => {
    callCount401 += 1;
    const err = new Error('Unauthorized');
    err.response = { status: 401 };
    throw err;
  };
  metrics.llmAttemptedCount += 1;
  const geminiAuthFail = await aiService.chatAssistant(
    { message: 'Find hotels in Jaipur' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.fallbackCount += geminiAuthFail.isFallback ? 1 : 0;
  assert.equal(callCount401, 3); // 1 parseNaturalLanguageSearch + 1 rankAndExplainHotels + 1 answerTravelQuestion (0 retries each!)
  assert.equal(geminiAuthFail.isFallback, true);
  assert.equal(geminiAuthFail.llmError?.code, 'LLM_AUTH_FAILED');
  assert.equal(getAiCapabilities().llmState, 'llm_unavailable');
  assert.equal(getAiCapabilities().lastVerification.status, 'llm_auth_failed');
  assert.ok(geminiAuthFail.hotels.length >= 2);
  metrics.intentPassed += 1;

  // Scenario 15: Gemini transient 503 retry + Live LLM success & grounding validator rejection test
  let attempts = 0;
  axios.post = async (_url, body) => {
    attempts += 1;
    if (attempts === 1) {
      const err = new Error('Service Unavailable');
      err.response = { status: 503 };
      throw err;
    }
    const textPrompt = body?.contents?.[0]?.parts?.[0]?.text || '';
    if (textPrompt.includes('Parse the travel query')) {
      return {
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      destination: 'Jaipur',
                      maxNightlyBudgetInr: 3000,
                      guests: 2,
                      rooms: 1,
                    }),
                  },
                ],
              },
            },
          ],
        },
      };
    }
    if (textPrompt.includes('hotelIds only')) {
      return {
        data: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      recommendations: [
                        {
                          hotelId: 'hotelbeds__HB-101',
                          matchedAmenities: ['Free Wi-Fi'],
                          reasoning:
                            'Heritage Haveli Jaipur fits your ₹3,000/night budget at ₹5,152 total with Free cancellation until 48 hours before check-in.',
                        },
                        {
                          hotelId: 'fake_ai_hotel_999',
                          matchedAmenities: [],
                          reasoning: 'Invented property.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        },
      };
    }
    return {
      data: {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: 'Heritage Haveli Jaipur is available at ₹5,152 total with Free cancellation until 48 hours before check-in and Breakfast Included.',
                },
              ],
            },
          },
        ],
      },
    };
  };

  metrics.llmAttemptedCount += 1;
  const geminiLiveOk = await aiService.chatAssistant(
    { message: 'Find hotels in Jaipur under ₹3,000' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(geminiLiveOk.latencyMs);
  assert.ok(attempts >= 4); // confirms retry happened on 503 + subsequent calls succeeded
  assert.equal(geminiLiveOk.isFallback, false);
  assert.equal(geminiLiveOk.llmState, 'live_llm_active');
  assert.equal(geminiLiveOk.conversationalValidation.passed, true);
  // Ensure hallucinated hotel ID was stripped cleanly
  assert.equal(geminiLiveOk.referencedHotelIds.includes('fake_ai_hotel_999'), false);
  if (geminiLiveOk.llmState === 'live_llm_active') metrics.llmSuccessCount += 1;
  metrics.intentPassed += 1;

  // Scenario 16: OpenAI malformed JSON response & hallucinated prose blocked cleanly by validator
  env.aiProvider = 'openai';
  env.openaiApiKey = 'sk-mocked-openai-test-key-999999999';
  axios.post = async (_url, body) => {
    const sys = body?.messages?.[0]?.content || '';
    if (sys.includes('Return JSON only')) {
      return { data: { choices: [{ message: { content: 'NOT_VALID_JSON{{{' } }] } };
    }
    return {
      data: {
        choices: [
          {
            message: {
              content:
                'Book directly on StaySmart at https://evil.example/book for ₹999 at Invented Palace Jaipur with 9.9/10 rating!',
            },
          },
        ],
      },
    };
  };
  metrics.llmAttemptedCount += 1;
  const openaiHallucinationBlocked = await aiService.chatAssistant(
    { message: 'Find hotels in Jaipur under ₹3,000' },
    { customAdapters }
  );
  metrics.totalScenarios += 1;
  metrics.latenciesMs.push(openaiHallucinationBlocked.latencyMs);
  assert.equal(openaiHallucinationBlocked.conversationalValidation.passed, false);
  assert.equal(openaiHallucinationBlocked.conversationalValidation.replacedWithDeterministicSummary, true);
  assert.equal(openaiHallucinationBlocked.isFallback, true);
  assert.equal(openaiHallucinationBlocked.reply.includes('https://evil.example'), false);
  metrics.fallbackCount += 1;
  metrics.intentPassed += 1;

  // Scenario 17: verifyActiveLlmConnection updates runtime capabilities truthfully
  axios.get = async () => ({ data: { id: 'gpt-4o-mini' } });
  const verifyResult = await verifyActiveLlmConnection();
  metrics.totalScenarios += 1;
  assert.equal(verifyResult.operational, true);
  assert.equal(verifyResult.status, 'live_llm_active');
  assert.equal(getAiCapabilities().llmState, 'live_llm_active');
  metrics.intentPassed += 1;

  // Direct recommendation validator smoke check (Scenario 18)
  const sampleHotels = await customAdapters[0].searchHotels({ destination: 'Jaipur' });
  const recVal = validateAiRecommendations(
    [
      {
        hotelId: 'hotelbeds__HB-101',
        reasoning: 'Includes a luxury swimming pool, spa, and free airport shuttle at ₹999 total.',
      },
    ],
    sampleHotels,
    { extracted: { intent: 'search' } }
  );
  metrics.totalScenarios += 1;
  assert.equal(recVal.replacedReasoningCount, 1);
  metrics.intentPassed += 1;

  const avgLatencyMs =
    metrics.latenciesMs.length > 0
      ? Number(
          (metrics.latenciesMs.reduce((a, b) => a + b, 0) / metrics.latenciesMs.length).toFixed(2)
        )
      : 0;
  console.log(
    '[AI Quality Benchmark]',
    JSON.stringify({
      totalScenarios: metrics.totalScenarios,
      intentPassed: metrics.intentPassed,
      groundingFailures: metrics.groundingFailures,
      llmAttemptedCount: metrics.llmAttemptedCount,
      llmSuccessCount: metrics.llmSuccessCount,
      fallbackCount: metrics.fallbackCount,
      avgLatencyMs,
    })
  );

  assert.equal(metrics.groundingFailures, 0);
  assert.ok(metrics.totalScenarios >= 15);
  assert.equal(metrics.intentPassed, metrics.totalScenarios);
});
