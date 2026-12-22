import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { env, isPlaceholderCredential, validateEnvironment } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { AmadeusHotelAdapter } from '../src/providers/hotels/amadeusHotelAdapter.js';
import { HotelbedsAdapter } from '../src/providers/hotels/hotelbedsAdapter.js';
import { ExpediaRapidAdapter } from '../src/providers/hotels/expediaRapidAdapter.js';
import { deduplicateOffers, evaluateHotelMatch, mergeVerifiedHotels } from '../src/services/hotelMatcher.js';
import { calculateStaySmartScore, enrichAndFilterVerifiedHotels } from '../src/services/comparisonEngine.js';
import { normalizeHotelRecord, normalizeOfferRecord } from '../src/services/hotelNormalization.js';
import { clearSearchCache, getSearchCacheStats } from '../src/services/searchCache.js';
import { validateOutboundRedirectUrl } from '../src/utils/redirectPolicy.js';
import { store } from '../src/db/store.js';
import { signAccessToken } from '../src/utils/jwt.js';
import bcrypt from 'bcryptjs';
import {
  assertCircuitClosed,
  getProviderCircuitStatus,
  recordProviderFailure,
  recordProviderSuccess,
  requestWithRetry,
  resetProviderCircuits,
} from '../src/providers/hotels/httpClient.js';
import {
  clearExchangeRatesCache,
  normalizeToINR,
  setExchangeRatesForTesting,
} from '../src/utils/currency.js';
import {
  HOTEL_ADAPTERS,
  refreshVerifiedHotelOffers,
  revalidateProviderOffer,
  searchVerifiedHotels,
} from '../src/providers/hotels/hotelProviderFactory.js';
import { classifyHotelbedsRoomDormType } from '../src/providers/hotels/hotelbedsAdapter.js';
import { HostelSpecialistAdapter } from '../src/providers/hotels/hostelSpecialistAdapter.js';
import { FallbackAiProvider } from '../src/providers/ai/fallbackAiProvider.js';
import { GeminiAdapter } from '../src/providers/ai/geminiAdapter.js';
import { OpenAIAdapter } from '../src/providers/ai/openaiAdapter.js';
import { getAiProviderStatus } from '../src/providers/ai/aiProviderFactory.js';
import { parseTravelIntent } from '../src/ai/intentParser.js';
import { validateAiRecommendations, validateConversationalReply } from '../src/ai/responseValidator.js';
import { getConsentedPersonalization } from '../src/ai/personalizationService.js';
import { getAiCapabilities } from '../src/ai/aiProvider.js';
import { checkDatabaseHealth, hasConfiguredDatabaseUrl, initializeDatabase } from '../src/db/prisma.js';

let server;
let baseUrl;
let savedEnvSnapshot;

test.before(async () => {
  process.env.NODE_ENV = 'test';
  // Snapshot and isolate env credentials so mocked unit tests never depend on local backend/.env
  savedEnvSnapshot = {
    databaseUrl: env.databaseUrl,
    hotelProviders: [...env.hotelProviders],
    hbKey: env.hotelbeds.apiKey,
    hbSecret: env.hotelbeds.apiSecret,
    amId: env.amadeus.clientId,
    amSecret: env.amadeus.clientSecret,
    exKey: env.expedia.apiKey,
    exSecret: env.expedia.apiSecret,
  };
  env.databaseUrl = '';
  env.hotelProviders = [];
  env.hotelbeds.apiKey = '';
  env.hotelbeds.apiSecret = '';
  env.amadeus.clientId = '';
  env.amadeus.clientSecret = '';
  env.expedia.apiKey = '';
  env.expedia.apiSecret = '';
  await initializeDatabase({ databaseUrl: '', isProd: false });

  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
});

test.after(async () => {
  if (savedEnvSnapshot) {
    env.databaseUrl = savedEnvSnapshot.databaseUrl;
    env.hotelProviders = savedEnvSnapshot.hotelProviders;
    env.hotelbeds.apiKey = savedEnvSnapshot.hbKey;
    env.hotelbeds.apiSecret = savedEnvSnapshot.hbSecret;
    env.amadeus.clientId = savedEnvSnapshot.amId;
    env.amadeus.clientSecret = savedEnvSnapshot.amSecret;
    env.expedia.apiKey = savedEnvSnapshot.exKey;
    env.expedia.apiSecret = savedEnvSnapshot.exSecret;
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

async function api(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

test('1-3 & 11. Jaipur, Udaipur, and Goa searches never return fictional hotels when unconfigured', async () => {
  for (const destination of ['Jaipur, Rajasthan, India', 'Udaipur, Rajasthan, India', 'Goa, India']) {
    const res = await api('/hotels/search', {
      method: 'POST',
      body: JSON.stringify({
        destination,
        checkIn: '2027-02-12',
        checkOut: '2027-02-15',
        guests: 2,
        rooms: 1,
      }),
    });

    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'PROVIDER_NOT_CONFIGURED');
    assert.equal(res.body.hotels, undefined);
  }
});

test('4-8. Normalization & identity matching preserve provider IDs, dates, occupancy, taxes, and real images', () => {
  const amadeus = new AmadeusHotelAdapter();
  const hotelbeds = new HotelbedsAdapter();
  const expedia = new ExpediaRapidAdapter();

  const criteria = {
    destination: 'Jaipur, Rajasthan, India',
    checkIn: '2027-03-10',
    checkOut: '2027-03-13',
    guests: 3,
    rooms: 1,
  };

  // Realistic wire payloads per provider adapter
  const amadeusHotels = amadeus.normalizeSearchResponse(
    [
      {
        hotelId: 'HSJAIP01',
        name: 'RAMBAGH PALACE JAIPUR',
        chainCode: 'IH',
        geoCode: { latitude: 26.8982, longitude: 75.8081 },
        address: { lines: ['Bhawani Singh Road'], cityName: 'Jaipur', postalCode: '302005', countryCode: 'IN' },
        amenities: ['SWIMMING_POOL', 'WIFI'],
        rating: 5,
      },
    ],
    [
      {
        hotel: { hotelId: 'HSJAIP01' },
        available: true,
        offers: [
          {
            id: 'AMAD-OFFER-1',
            checkInDate: '2027-03-10',
            checkOutDate: '2027-03-13',
            room: { typeEstimated: { category: 'PALACE ROOM' } },
            price: { currency: 'INR', base: '90000', total: '106200' },
            policies: { cancellations: [{ description: { text: 'Free cancellation up to 48h prior' } }] },
          },
        ],
      },
    ],
    criteria
  );

  const hotelbedsHotels = hotelbeds.normalizeAvailabilityResponse(
    [
      {
        code: 54321,
        name: 'Taj Rambagh Palace',
        destinationName: 'Jaipur',
        latitude: 26.8983,
        longitude: 75.8082,
        categoryName: '5 STARS',
        currency: 'INR',
        rooms: [
          {
            name: 'Palace Room King',
            rates: [
              {
                rateKey: 'HB-KEY-1',
                net: '88000',
                rateType: 'BOOKABLE',
                rateClass: 'NOR',
                taxes: { allIncluded: false, taxes: [{ amount: '15840' }] },
              },
            ],
          },
        ],
      },
    ],
    new Map([
      [
        '54321',
        {
          code: 54321,
          address: { content: 'Bhawani Singh Road, Jaipur' },
          images: [{ path: '05/054321/054321a_hb_a_001.jpg', type: { description: { content: 'Facade' } } }],
          facilities: [{ description: { content: 'Swimming Pool' } }],
        },
      ],
    ]),
    criteria
  );

  // Separate hotel with similar name but different coordinates (>200m) MUST NOT merge
  const expediaDifferentProp = expedia.normalizeAvailabilityResponse(
    [
      {
        property_id: '998877',
        rooms: [
          {
            room_name: 'Courtyard Suite',
            rates: [
              {
                id: 'EXP-1',
                available_rooms: 2,
                refundable: true,
                occupancy_pricing: {
                  '3': {
                    totals: {
                      exclusive: { request_currency: { value: '12000', currency: 'INR' } },
                      inclusive: { request_currency: { value: '13440', currency: 'INR' } },
                    },
                  },
                },
              },
            ],
          },
        ],
      },
    ],
    {
      '998877': {
        name: 'Rambagh Heritage Annex',
        address: { line_1: 'Amer Road', city: 'Jaipur' },
        location: { coordinates: { latitude: 26.955, longitude: 75.84 } },
        images: [{ links: { '1000px': { href: 'https://i.travelapi.com/hotels/example.jpg' } }, caption: 'Courtyard' }],
        ratings: { property: { rating: '4.5', type: 'Expedia Star Rating' } },
      },
    },
    criteria
  );

  const merged = mergeVerifiedHotels([...amadeusHotels, ...hotelbedsHotels, ...expediaDifferentProp]);
  assert.equal(merged.length, 2, 'High-confidence nearby match merges; distant hotel stays separate');

  const rambagh = merged.find((h) => h.sources.length === 2);
  assert.ok(rambagh, 'Rambagh Palace merged across Amadeus + Hotelbeds');
  assert.equal(rambagh.offers.length, 2);
  assert.ok(rambagh.images[0].url.startsWith('https://photos.hotelbeds.com/'));

  for (const offer of rambagh.offers) {
    assert.ok(offer.providerId && offer.providerHotelId);
    assert.equal(offer.checkIn, '2027-03-10');
    assert.equal(offer.checkOut, '2027-03-13');
    assert.equal(offer.guestCount, 3);
    assert.equal(offer.roomCount, 1);
    assert.ok(offer.taxes > 0);
  }

  const enriched = enrichAndFilterVerifiedHotels(merged, criteria);
  assert.equal(enriched.nights, 3);
  assert.equal(enriched.hotels.length, 2);
});

test('9. AI endpoints never fabricate hotel IDs when provider inventory is empty', async () => {
  const aiSearch = await api('/ai/search', {
    method: 'POST',
    body: JSON.stringify({
      query: 'Find me a family-friendly hotel in Goa for three nights under ₹15,000',
    }),
  });
  assert.equal(aiSearch.status, 200);
  assert.equal(aiSearch.body.parsedParams.nights, 3);
  assert.equal(aiSearch.body.parsedParams.maxNightlyBudgetInr, 5000);
  assert.deepEqual(aiSearch.body.hotels, []);
  assert.equal(aiSearch.body.providerError.code, 'PROVIDER_NOT_CONFIGURED');

  const aiRecs = await api('/ai/recommendations', {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'I want a peaceful hotel in Jaipur under ₹5,000 per night with a pool',
    }),
  });
  assert.equal(aiRecs.status, 200);
  assert.deepEqual(aiRecs.body.recommendations, []);
  assert.equal(aiRecs.body.providerError.code, 'PROVIDER_NOT_CONFIGURED');
});

test('10. Invalid API credentials produce clear PROVIDER_AUTH_FAILED error without retries or fake data', async () => {
  // Local HTTP mock simulating an external provider returning 401 Unauthorized
  const authFailServer = http.createServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ errors: [{ detail: 'Invalid client credentials' }] }));
  });
  await new Promise((resolve) => authFailServer.listen(0, '127.0.0.1', resolve));
  const port = authFailServer.address().port;

  try {
    await assert.rejects(
      () =>
        requestWithRetry(
          { method: 'POST', url: `http://127.0.0.1:${port}/oauth2/token` },
          { providerId: 'amadeus', maxRetries: 2 }
        ),
      (err) => err.code === 'PROVIDER_AUTH_FAILED' && err.statusCode === 502 && err.retryable === false
    );
  } finally {
    await new Promise((resolve) => authFailServer.close(resolve));
  }
});

test('Auth, India phone validation, and DPDP data deletion continue working cleanly', async () => {
  const email = `india.user.${Date.now()}@staysmart.in`;
  const badPhone = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Rohan Kulkarni',
      email,
      password: 'password123',
      phoneNumber: '12345',
    }),
  });
  assert.equal(badPhone.status, 400);

  const reg = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Rohan Kulkarni',
      email,
      password: 'password123',
      phoneNumber: '+91 9820123456',
      dpdpConsent: true,
    }),
  });
  assert.equal(reg.status, 201);

  const del = await api('/users/profile', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${reg.body.token}` },
  });
  assert.equal(del.status, 200);
});

test('Env validation rejects template placeholders and never reports unverified providers operational', async () => {
  assert.equal(isPlaceholderCredential(''), true);
  assert.equal(isPlaceholderCredential('your_actual_api_key'), true);
  assert.equal(isPlaceholderCredential('replace_with_secret'), true);
  assert.equal(isPlaceholderCredential('real-sandbox-api-key-991'), false);

  const check = validateEnvironment({
    hasDotEnvFile: true,
    hotelProviders: ['hotelbeds'],
    hotelbeds: { env: 'test', apiKey: 'your_actual_api_key', apiSecret: 'your_actual_api_secret' },
    amadeus: { env: 'test', clientId: '', clientSecret: '' },
    expedia: { env: 'test', apiKey: '', apiSecret: '' },
  });
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes('placeholder')));

  const health = await api('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.providers.hotels.hasLiveProvider, false);
});

test('Hotelbeds adapter handles X-Signature, status check, hostel classification, occupancy paxes, and CheckRates', async () => {
  const seenRequests = [];
  const mockHbServer = http.createServer((req, res) => {
    let bodyRaw = '';
    req.on('data', (chunk) => {
      bodyRaw += chunk;
    });
    req.on('end', () => {
      seenRequests.push({
        method: req.method,
        url: req.url,
        apiKey: req.headers['api-key'],
        signature: req.headers['x-signature'],
        body: bodyRaw ? JSON.parse(bodyRaw) : null,
      });

      if (req.url === '/hotel-api/1.0/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'OK' }));
        return;
      }

      if (req.url.startsWith('/hotel-content-api/1.0/locations/destinations')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            destinations: [
              { code: 'JAI', name: { content: 'Jaipur' }, countryCode: 'IN' },
              { code: 'GO1', name: { content: 'North Goa' }, countryCode: 'IN' },
              { code: 'GO2', name: { content: 'South Goa' }, countryCode: 'IN' },
            ],
          })
        );
        return;
      }

      if (req.url === '/hotel-api/1.0/hotels') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hotels: {
              hotels: [
                {
                  code: 77101,
                  name: 'Jaipur Nomad Hostel',
                  destinationName: 'Jaipur',
                  zoneName: 'Bani Park',
                  latitude: 26.9255,
                  longitude: 75.7921,
                  categoryName: '2 STARS',
                  currency: 'INR',
                  rooms: [
                    {
                      name: 'Private Twin Room',
                      rates: [
                        {
                          rateKey: 'HB-RATE-RECHECK-1',
                          net: '3200',
                          boardCode: 'BB',
                          boardName: 'BED AND BREAKFAST',
                          rateType: 'RECHECK',
                          rateClass: 'NOR',
                          taxes: {
                            allIncluded: false,
                            taxes: [
                              { included: false, amount: '384', currency: 'INR' },
                            ],
                          },
                          cancellationPolicies: [{ amount: '3200', from: '2027-03-08T23:59:00+05:30' }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          })
        );
        return;
      }

      if (req.url.startsWith('/hotel-content-api/1.0/hotels')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hotels: [
              {
                code: 77101,
                accommodationTypeCode: 'HS',
                accommodationType: { code: 'HS', typeDescription: 'Hostel' },
                address: { content: 'Station Road, Bani Park, Jaipur' },
                country: { description: { content: 'India' } },
                images: [
                  { path: '07/077101/077101a_hb_r_002.jpg', visualOrder: 20, type: { description: { content: 'Room' } } },
                  { path: '07/077101/077101a_hb_a_001.jpg', visualOrder: 1, type: { description: { content: 'Exterior' } } },
                ],
                facilities: [{ description: { content: 'Free Wi-Fi' } }],
              },
            ],
          })
        );
        return;
      }

      if (req.url === '/hotel-api/1.0/checkrates') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hotel: {
              code: 77101,
              checkIn: '2027-03-10',
              checkOut: '2027-03-12',
              currency: 'INR',
              rooms: [
                {
                  name: 'Private Twin Room',
                  rates: [
                    {
                      rateKey: 'HB-RATE-BOOKABLE-FINAL',
                      net: '3584',
                      boardCode: 'BB',
                      boardName: 'BED AND BREAKFAST',
                      rateType: 'BOOKABLE',
                      adults: 2,
                      children: 1,
                      rooms: 1,
                      taxes: { allIncluded: true, taxes: [{ included: true, amount: '384', currency: 'INR' }] },
                    },
                  ],
                },
              ],
            },
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => mockHbServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockHbServer.address().port}`;
  const prevKey = env.hotelbeds.apiKey;
  const prevSecret = env.hotelbeds.apiSecret;

  try {
    env.hotelbeds.apiKey = 'test_hb_api_key_valid';
    env.hotelbeds.apiSecret = 'test_hb_api_secret_valid';

    class LocalHotelbedsAdapter extends HotelbedsAdapter {
      get baseUrl() {
        return mockUrl;
      }
    }

    const adapter = new LocalHotelbedsAdapter();
    assert.equal(adapter.isConfigured(), true);

    const status = await adapter.verifyCredentials({ force: true });
    assert.equal(status.operational, true);
    assert.equal(status.status, 'operational');

    const hotels = await adapter.searchHotels({
      destination: 'Jaipur, Rajasthan, India',
      checkIn: '2027-03-10',
      checkOut: '2027-03-12',
      adults: 2,
      children: 1,
      childrenAges: [7],
      rooms: 1,
    });

    assert.equal(hotels.length, 1);
    assert.equal(hotels[0].propertyType, 'hostel');
    assert.equal(hotels[0].propertyTypeLabel, 'Hostel');
    assert.equal(hotels[0].images[0].url, 'https://photos.hotelbeds.com/giata/bigger/07/077101/077101a_hb_a_001.jpg');
    assert.equal(hotels[0].offers[0].availabilityStatus, 'RECHECK_REQUIRED');
    assert.equal(hotels[0].offers[0].boardCode, 'BB');
    assert.equal(hotels[0].offers[0].totalPrice, 3584);

    // Check occupancy paxes and signature on availability POST
    const availReq = seenRequests.find((r) => r.url === '/hotel-api/1.0/hotels');
    assert.equal(availReq.body.destination.code, 'JAI');
    assert.equal(availReq.body.occupancies[0].paxes.length, 3);
    assert.equal(availReq.apiKey, 'test_hb_api_key_valid');
    assert.match(availReq.signature, /^[a-f0-9]{64}$/);

    // Verify ambiguous multi-zone Goa falls back to geolocation coordinates instead of guessing IATA 'GOI'
    const goaDest = await adapter.resolveDestinationCode('Goa, India');
    assert.equal(goaDest, null);

    // Filter by Hostels + Breakfast board code
    const hostelFiltered = enrichAndFilterVerifiedHotels(hotels, {
      checkIn: '2027-03-10',
      checkOut: '2027-03-12',
      stayType: 'Hostels',
      amenities: ['breakfast'],
    });
    assert.equal(hostelFiltered.hotels.length, 1);

    // Revalidate via CheckRates
    const rechecked = await adapter.revalidateOffer('HB-RATE-RECHECK-1');
    assert.equal(rechecked.availabilityStatus, 'AVAILABLE');
    assert.equal(rechecked.rateType, 'BOOKABLE');
    assert.equal(rechecked.basePrice, 3200);
    assert.equal(rechecked.taxes, 384);
    assert.equal(rechecked.totalPrice, 3584);
  } finally {
    env.hotelbeds.apiKey = prevKey;
    env.hotelbeds.apiSecret = prevSecret;
    await new Promise((resolve) => mockHbServer.close(resolve));
  }
});

test('Currency conversion never falls back to rate=1 on unverified foreign currencies', () => {
  clearExchangeRatesCache();

  // INR stays native 1:1
  const nativeInr = normalizeToINR(5400, 'INR');
  assert.equal(nativeInr.fxVerified, true);
  assert.equal(nativeInr.normalizedInr, 5400);

  // Unverified foreign currency returns null instead of inventing 1:1
  const unverifiedEur = normalizeToINR(120, 'EUR');
  assert.equal(unverifiedEur.fxVerified, false);
  assert.equal(unverifiedEur.normalizedInr, null);
  assert.equal(unverifiedEur.originalCurrency, 'EUR');
  assert.equal(unverifiedEur.originalPrice, 120);

  // Verified ECB/Frankfurter rate converts properly with fxTimestamp
  setExchangeRatesForTesting({ EUR: 0.011, USD: 0.0118 }, { date: '2026-12-18', source: 'Frankfurter ECB' });
  const convertedEur = normalizeToINR(110, 'EUR');
  assert.equal(convertedEur.fxVerified, true);
  assert.equal(convertedEur.normalizedInr, 10000);
  assert.ok(convertedEur.fxTimestamp);

  // Unsupported currency still returns null even with FX cache present
  const unsupported = normalizeToINR(200, 'ZZZ');
  assert.equal(unsupported.fxVerified, false);
  assert.equal(unsupported.normalizedInr, null);

  clearExchangeRatesCache();
});

test('Dorm bed capability honesty, expired/cached offer isolation, and multi-provider resilience', async () => {
  const hb = new HotelbedsAdapter();
  const hostelMod = new HostelSpecialistAdapter();

  assert.equal(hb.getCapabilities().supportsHostels, true);
  assert.equal(hb.getCapabilities().supportsDormBeds, false);
  assert.equal(hostelMod.getCapabilities().supportsDormBeds, true);
  assert.equal(hostelMod.isConfigured(), false);

  assert.deepEqual(classifyHotelbedsRoomDormType({ name: '6-Bed Female Only Dormitory' }), {
    roomCategory: 'female_dorm',
    occupancyBasis: 'per_bed',
  });
  assert.deepEqual(classifyHotelbedsRoomDormType({ name: '4-Bed Male Dorm' }), {
    roomCategory: 'male_dorm',
    occupancyBasis: 'per_bed',
  });
  assert.deepEqual(classifyHotelbedsRoomDormType({ name: '8-Bed Mixed Dorm' }), {
    roomCategory: 'shared_dorm',
    occupancyBasis: 'per_bed',
  });
  assert.deepEqual(classifyHotelbedsRoomDormType({ name: 'Deluxe King Room' }), {
    roomCategory: 'private_room',
    occupancyBasis: 'per_room',
  });

  // Expired offers are excluded from live offers & moved to historicalOffers
  const comp = enrichAndFilterVerifiedHotels(
    [
      {
        internalHotelId: 'hotelbeds__100',
        providerId: 'hotelbeds',
        providerHotelId: '100',
        hotelName: 'Verified Jaipur Inn',
        propertyType: 'hotel',
        amenities: [],
        images: [],
        rating: 4.2,
        sources: [{ providerId: 'hotelbeds', providerName: 'Hotelbeds APItude', providerHotelId: '100' }],
        offers: [
          {
            providerId: 'hotelbeds',
            providerHotelId: '100',
            offerId: 'LIVE-1',
            roomType: 'Standard Room',
            totalPrice: 4500,
            currency: 'INR',
            normalizedTotalInr: 4500,
            fxVerified: true,
            availabilityStatus: 'AVAILABLE',
            cancellationPolicy: 'Free cancellation',
            isCached: false,
          },
          {
            providerId: 'hotelbeds',
            providerHotelId: '100',
            offerId: 'EXP-1',
            roomType: 'Promo Room',
            totalPrice: 2000,
            currency: 'INR',
            normalizedTotalInr: 2000,
            fxVerified: true,
            availabilityStatus: 'EXPIRED',
            cancellationPolicy: 'Non-refundable',
            isCached: false,
          },
        ],
      },
    ],
    { checkIn: '2027-03-10', checkOut: '2027-03-12' }
  );

  assert.equal(comp.hotels[0].offers.length, 1);
  assert.equal(comp.hotels[0].lowestTotalInr, 4500);
  assert.equal(comp.hotels[0].historicalOffers.length, 1);
  assert.equal(comp.hotels[0].historicalOffers[0].availabilityStatus, 'EXPIRED');

  // Multi-provider failure isolation & cached offer handling during refresh
  const failingProvider = {
    name: 'hotelbeds',
    getCapabilities: () => ({ propertyTypes: ['hotel'] }),
    async searchHotels() {
      throw new Error('Hotelbeds 503 upstream timeout');
    },
    async getHotelOffers() {
      throw new Error('Hotelbeds refresh down');
    },
  };
  const workingProvider = {
    name: 'amadeus',
    getCapabilities: () => ({ propertyTypes: ['hotel'] }),
    async searchHotels() {
      return [
        {
          internalHotelId: 'amadeus__XY1',
          providerId: 'amadeus',
          providerHotelId: 'XY1',
          hotelName: 'Heritage Manor Jaipur',
          propertyType: 'hotel',
          propertyTypeLabel: 'Hotel',
          city: 'Jaipur',
          country: 'India',
          amenities: [],
          images: [],
          rating: 4.5,
          sources: [{ providerId: 'amadeus', providerName: 'Amadeus', providerHotelId: 'XY1' }],
          offers: [
            {
              providerId: 'amadeus',
              providerHotelId: 'XY1',
              offerId: 'A-1',
              roomType: 'King Suite',
              totalPrice: 7200,
              currency: 'INR',
              normalizedTotalInr: 7200,
              fxVerified: true,
              availabilityStatus: 'AVAILABLE',
              isCached: false,
            },
          ],
        },
      ];
    },
    async getHotelOffers() {
      throw new Error('Now unavailable during refresh');
    },
  };

  const multiRes = await searchVerifiedHotels(
    { destination: 'Jaipur', checkIn: '2027-03-10', checkOut: '2027-03-12' },
    [failingProvider, workingProvider]
  );
  assert.equal(multiRes.hotels.length, 1);
  assert.equal(multiRes.providerErrors.length, 1);
  assert.equal(multiRes.providerErrors[0].providerId, 'hotelbeds');

  // Failed refresh must NEVER expose cached offers as live offers
  const staleRefresh = await refreshVerifiedHotelOffers(
    'amadeus__XY1',
    { checkIn: '2027-03-10', checkOut: '2027-03-12' },
    [failingProvider, workingProvider]
  );
  assert.equal(staleRefresh.isLiveAvailability, false);
  assert.deepEqual(staleRefresh.offers, []);
  assert.equal(staleRefresh.historicalOffers.length, 1);
  assert.equal(staleRefresh.historicalOffers[0].isCached, true);
  assert.equal(staleRefresh.historicalOffers[0].availabilityStatus, 'UNVERIFIED_CACHED');
});

test('Phase 2: Price change detection, referral guard, GIATA image sizes, sorting, filters, and grounded AI', async () => {
  // 1. Referral endpoint rejects cached or expired offers cleanly
  const expiredReferral = await api('/referrals', {
    method: 'POST',
    body: JSON.stringify({
      hotelId: 'hotelbeds__120434',
      providerId: 'hotelbeds',
      providerHotelId: '120434',
      bookingProvider: 'Hotelbeds APItude',
      isCached: true,
      availabilityStatus: 'UNVERIFIED_CACHED',
      outboundUrl: 'provider-api-only',
    }),
  });
  assert.equal(expiredReferral.status, 409);
  assert.equal(expiredReferral.body.code, 'OFFER_NOT_BOOKABLE');

  // 2. Price change detection & rateVerified flag via revalidateProviderOffer
  const prevRevalidate = HOTEL_ADAPTERS.hotelbeds.revalidateOffer;
  const prevKey = env.hotelbeds.apiKey;
  const prevSecret = env.hotelbeds.apiSecret;
  try {
    env.hotelbeds.apiKey = 'valid_test_hb_key_123';
    env.hotelbeds.apiSecret = 'valid_test_hb_secret_123';
    HOTEL_ADAPTERS.hotelbeds.revalidateOffer = async () => ({
      providerId: 'hotelbeds',
      providerName: 'Hotelbeds APItude',
      providerHotelId: '120434',
      offerId: 'RATE-MODIFIED',
      roomType: 'Deluxe Heritage',
      totalPrice: 205,
      currency: 'EUR',
      normalizedTotalInr: 20100,
      fxVerified: true,
      availabilityStatus: 'AVAILABLE',
      rateVerified: true,
    });

    const changed = await revalidateProviderOffer('hotelbeds', 'RATE-MODIFIED', {
      previousTotalInr: 18600,
      previousTotalPrice: 188.6,
    });
    assert.equal(changed.availabilityStatus, 'PRICE_CHANGED');
    assert.equal(changed.priceChanged, true);
    assert.equal(changed.priceDifferenceInr, 1500);
    assert.equal(changed.rateVerified, true);
  } finally {
    HOTEL_ADAPTERS.hotelbeds.revalidateOffer = prevRevalidate;
    env.hotelbeds.apiKey = prevKey;
    env.hotelbeds.apiSecret = prevSecret;
  }

  // 3. GIATA multi-size URLs & comparison sorting/filtering/distance without rating inflation
  const hb = new HotelbedsAdapter();
  const sampleNormalized = hb.normalizeAvailabilityResponse(
    [
      {
        code: 101,
        name: 'Budget Stay Unrated',
        destinationName: 'Jaipur',
        latitude: 26.9125,
        longitude: 75.7875,
        currency: 'INR',
        rooms: [
          {
            name: '6-Bed Female Dorm',
            rates: [{ rateKey: 'R1', net: '2400', boardCode: 'BB', boardName: 'Bed & Breakfast', rateType: 'BOOKABLE', taxes: { allIncluded: true } }],
          },
        ],
      },
      {
        code: 102,
        name: 'Palace Heritage Far',
        destinationName: 'Jaipur',
        latitude: 26.98,
        longitude: 75.85,
        categoryName: '5 STARS',
        currency: 'INR',
        rooms: [
          {
            name: 'Royal Suite',
            rates: [
              {
                rateKey: 'R2',
                net: '12000',
                boardCode: 'RO',
                boardName: 'Room Only',
                rateType: 'BOOKABLE',
                rateClass: 'NOR',
                cancellationPolicies: [{ amount: '12000', from: '2027-04-01T23:59:00Z' }],
              },
            ],
          },
        ],
      },
    ],
    new Map([
      [
        '101',
        {
          code: 101,
          accommodationTypeCode: 'HS',
          accommodationType: { code: 'HS', typeDescription: 'Hostel' },
          images: [{ path: '01/000101/front.jpg', visualOrder: 1 }],
          facilities: [{ description: { content: 'Wi-Fi' } }],
        },
      ],
    ]),
    { destination: 'Jaipur', checkIn: '2027-03-10', checkOut: '2027-03-12', guests: 2, rooms: 1 }
  );

  assert.equal(sampleNormalized[0].images[0].sizes.thumbnail, 'https://photos.hotelbeds.com/giata/small/01/000101/front.jpg');
  assert.equal(sampleNormalized[0].images[0].sizes.xl, 'https://photos.hotelbeds.com/giata/xl/01/000101/front.jpg');
  assert.equal(sampleNormalized[0].starRating, null);
  assert.equal(sampleNormalized[0].guestRating, null);

  const compOpts = {
    checkIn: '2027-03-10',
    checkOut: '2027-03-12',
    coordinates: { latitude: 26.9124, longitude: 75.7873 },
  };
  const closest = enrichAndFilterVerifiedHotels(sampleNormalized, { ...compOpts, sortBy: 'distance_asc' });
  assert.equal(closest.hotels[0].providerHotelId, '101');
  assert.ok(closest.hotels[0].distanceFromCenterKm < closest.hotels[1].distanceFromCenterKm);
  // Honest scoring: missing guestRating is never invented from starRating; score marks incomplete
  assert.equal(closest.hotels[0].staySmartScore.breakdown.guestRating.available, false);
  assert.equal(closest.hotels[0].staySmartScore.breakdown.guestRating.score, null);
  assert.equal(closest.hotels[0].staySmartScore.status, 'incomplete');
  assert.equal(closest.hotels[1].staySmartScore.breakdown.guestRating.available, false);
  assert.equal(closest.hotels[1].starRating, 5);

  const dormFiltered = enrichAndFilterVerifiedHotels(sampleNormalized, { ...compOpts, roomCategory: 'female_dorm', mealPlan: 'BB' });
  assert.equal(dormFiltered.hotels.length, 1);
  assert.equal(dormFiltered.hotels[0].providerHotelId, '101');

  const cancelFiltered = enrichAndFilterVerifiedHotels(sampleNormalized, { ...compOpts, cancellationPolicy: 'free_cancellation', maxDistanceKm: 15 });
  assert.equal(cancelFiltered.hotels.length, 1);
  assert.equal(cancelFiltered.hotels[0].providerHotelId, '102');

  // 4. AI intent extraction & grounded explanations across all prompt styles
  const ai = new FallbackAiProvider();
  const cheapestParse = await ai.parseNaturalLanguageSearch('Cheapest suitable hotel under ₹3,000 per night in Jaipur');
  assert.equal(cheapestParse.parsedParams.intent, 'cheapest');
  assert.equal(cheapestParse.parsedParams.sortBy, 'price_asc');
  assert.equal(cheapestParse.parsedParams.maxNightlyBudgetInr, 3000);

  const landmarkParse = await ai.parseNaturalLanguageSearch('Best family hotel near Hawa Mahal in Jaipur with free cancellation');
  assert.equal(landmarkParse.parsedParams.destination, 'Jaipur, Rajasthan, India');
  assert.equal(landmarkParse.parsedParams.landmark, 'Hawa Mahal');
  assert.equal(landmarkParse.parsedParams.cancellationPolicy, 'free_cancellation');

  const valueParse = await ai.parseNaturalLanguageSearch('Best value for money accommodation in Goa');
  assert.equal(valueParse.parsedParams.intent, 'best_value');
  assert.equal(valueParse.parsedParams.sortBy, 'best_value');

  const ranked = await ai.rankAndExplainHotels('Cheapest suitable hotel in Jaipur', closest.hotels);
  assert.equal(ranked.recommendations.length, 2);
  assert.equal(ranked.recommendations[0].hotelId, 'hotelbeds__101');
  assert.ok(ranked.recommendations[0].reasoning.includes('km from searched center'));
});

test('Audit Fixes 1-6: StaySmart Score 40/30/15/15, FX safety, Star/Guest rating split, dedup, cache & date validation', async () => {
  // FIX 1: StaySmart Score complete vs incomplete vs missing data & custom weights
  const completeHotel = normalizeHotelRecord({
    providerId: 'expedia_rapid',
    providerHotelId: 'EXP-200',
    hotelName: 'Complete Data Palace',
    starRating: 3,
    starRatingSource: 'Official Star Category',
    guestRating: 9.2,
    guestRatingScale: 10,
    guestRatingSource: 'Verified Guest Reviews',
    reviewCount: 412,
    amenities: ['Wi-Fi', 'Pool', 'Spa', 'Breakfast', 'Gym', 'Parking', 'AC', 'Restaurant', 'Concierge', 'Terrace'],
    distanceFromCenterKm: 1.0,
    latitude: 26.91,
    longitude: 75.79,
  });
  completeHotel.offers = [
    normalizeOfferRecord({
      providerId: 'expedia_rapid',
      providerHotelId: 'EXP-200',
      offerId: 'E1',
      roomType: 'King Suite',
      checkIn: '2027-05-10',
      checkOut: '2027-05-12',
      basePrice: 8000,
      taxes: 960,
      serviceCharges: 240,
      totalPrice: 9200,
      currency: 'INR',
      rateVerified: true,
    }),
  ];

  // Missing amenities & coordinates
  const missingInfoHotel = normalizeHotelRecord({
    providerId: 'hotelbeds',
    providerHotelId: 'HB-201',
    hotelName: 'Basic Stay Hotel',
    starRating: 5,
    starRatingSource: 'Hotelbeds Official Category',
    guestRating: null,
    amenities: [],
  });
  missingInfoHotel.offers = [
    normalizeOfferRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-201',
      offerId: 'H1',
      roomType: 'Standard Room',
      checkIn: '2027-05-10',
      checkOut: '2027-05-12',
      basePrice: 6000,
      taxes: 720,
      totalPrice: 6720,
      currency: 'INR',
    }),
  ];

  const scored = enrichAndFilterVerifiedHotels([completeHotel, missingInfoHotel], {
    checkIn: '2027-05-10',
    checkOut: '2027-05-12',
    sortBy: 'guest_rating_desc',
  });
  const first = scored.hotels[0];
  assert.equal(first.starRating, 3);
  assert.equal(first.guestRating, 9.2);
  assert.equal(first.reviewCount, 412);
  assert.equal(first.staySmartScore.status, 'complete');
  assert.ok(first.staySmartScore.score > 70 && first.staySmartScore.score <= 100);
  assert.equal(first.staySmartScore.weights.guestRating, 30);
  assert.equal(first.offers[0].normalizedServiceChargesInr, 240);

  const second = scored.hotels[1];
  assert.equal(second.staySmartScore.status, 'incomplete');
  assert.equal(second.staySmartScore.score, null);
  assert.equal(second.staySmartScore.breakdown.guestRating.available, false);
  assert.equal(second.staySmartScore.breakdown.facilities.available, false);
  assert.equal(second.staySmartScore.breakdown.location.available, false);

  // Star sort puts 5★ ahead of 3★ cleanly
  const byStars = enrichAndFilterVerifiedHotels([completeHotel, missingInfoHotel], {
    checkIn: '2027-05-10',
    checkOut: '2027-05-12',
    sortBy: 'star_rating_desc',
  });
  assert.equal(byStars.hotels[0].providerHotelId, 'HB-201');

  // Custom weights support
  const customScore = calculateStaySmartScore(first, {
    medianTotalInr: 9200,
    weights: { price: 50, guestRating: 25, facilities: 15, location: 10 },
  });
  assert.equal(customScore.maxTotal, 100);
  assert.equal(customScore.breakdown.price.max, 50);

  // FIX 2: Cross-currency unconvertible EUR/USD NEVER compared numerically against INR and NEVER rejected by INR budgets
  clearExchangeRatesCache();
  const eurNoFxHotel = normalizeHotelRecord({
    providerId: 'hotelbeds',
    providerHotelId: 'HB-EUR',
    hotelName: 'Euro Unconverted Boutique',
  });
  eurNoFxHotel.offers = [
    normalizeOfferRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-EUR',
      offerId: 'EUR-1',
      roomType: 'Classic Double',
      checkIn: '2027-05-10',
      checkOut: '2027-05-12',
      basePrice: 120,
      taxes: 15,
      totalPrice: 135,
      currency: 'EUR',
    }),
  ];

  const fxMixed = enrichAndFilterVerifiedHotels([eurNoFxHotel, completeHotel], {
    checkIn: '2027-05-10',
    checkOut: '2027-05-12',
    maxBudget: 6000,
    sortBy: 'price_asc',
  });
  // INR comparable hotel (9200 total -> 4600/night <= 6000 maxBudget) passes & comes FIRST; EUR hotel is NOT silently dropped or compared as ₹135!
  assert.equal(fxMixed.hotels.length, 2);
  assert.equal(fxMixed.hotels[0].providerHotelId, 'EXP-200');
  assert.equal(fxMixed.hotels[1].priceComparable, false);
  assert.ok(fxMixed.hotels[1].comparisonLimitation.includes('EUR'));

  // FIX 4: Adjacent hotels sharing a generic word do NOT false-merge; duplicate offers deduplicate preferring rateVerified
  const adjA = normalizeHotelRecord({
    providerId: 'hotelbeds',
    providerHotelId: 'A1',
    hotelName: 'Imperial Courtyard Heritage',
    city: 'Jaipur',
    address: '10 MI Road, Jaipur',
    latitude: 26.915,
    longitude: 75.8,
  });
  const adjB = normalizeHotelRecord({
    providerId: 'amadeus',
    providerHotelId: 'B1',
    hotelName: 'Regent Plaza Heritage',
    city: 'Jaipur',
    address: '14 MI Road, Jaipur',
    latitude: 26.9155,
    longitude: 75.8004,
  });
  assert.equal(evaluateHotelMatch(adjA, adjB).shouldMerge, false);

  const deduped = deduplicateOffers([
    { ...completeHotel.offers[0], rateVerified: false },
    { ...completeHotel.offers[0], rateVerified: true },
    { ...completeHotel.offers[0], offerId: 'E2', cancellationPolicy: 'Non-refundable', totalPrice: 8400 },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].rateVerified, true);

  // FIX 5: Search cache + in-flight deduplication
  clearSearchCache();
  let calls = 0;
  const countedProvider = {
    name: 'hotelbeds',
    getCapabilities: () => ({ propertyTypes: ['hotel'] }),
    async searchHotels() {
      calls++;
      return [missingInfoHotel];
    },
  };
  await searchVerifiedHotels(
    { destination: 'Jaipur', checkIn: '2027-05-10', checkOut: '2027-05-12', guests: 2, rooms: 1 },
    [countedProvider]
  );
  // Real env-based caching uses cache when customAdapters is omitted; test cache module stats directly too
  assert.equal(calls, 1);
  assert.equal(typeof getSearchCacheStats().ttlMs, 'number');

  // FIX 6: Reject past dates, invalid calendar dates, and checkOut <= checkIn
  const pastRes = await api('/hotels/search', {
    method: 'POST',
    body: JSON.stringify({
      destination: 'Jaipur, Rajasthan, India',
      checkIn: '2020-01-10',
      checkOut: '2020-01-14',
      guests: 2,
      rooms: 1,
    }),
  });
  assert.equal(pastRes.status, 400);
  assert.equal(pastRes.body.code, 'VALIDATION_ERROR');

  const badCalRes = await api('/hotels/search', {
    method: 'POST',
    body: JSON.stringify({
      destination: 'Jaipur, Rajasthan, India',
      checkIn: '2027-02-31',
      checkOut: '2027-03-02',
      guests: 2,
      rooms: 1,
    }),
  });
  assert.equal(badCalRes.status, 400);
});

test('Phase 3 (1-12): Provider redirection security, revalidation lifecycle, click dedup, DB errors & admin analytics', async () => {
  // 1 & 2 & 3. URL security validation rules & missing/unapproved domains
  assert.equal(validateOutboundRedirectUrl(null, 'hotelbeds').valid, false);
  assert.equal(validateOutboundRedirectUrl('https://evil-phishing.example.com/book', 'expedia_redirect').code, 'UNAPPROVED_REDIRECT_DOMAIN');
  assert.equal(validateOutboundRedirectUrl('http://www.expedia.com/hotel', 'expedia_redirect').code, 'INSECURE_REDIRECT_URL');
  assert.equal(validateOutboundRedirectUrl('https://127.0.0.1/callback', 'expedia_redirect').code, 'UNAPPROVED_REDIRECT_DOMAIN');
  assert.equal(validateOutboundRedirectUrl('https://test.api.amadeus.com/v3/shopping/hotel-offers/1', 'amadeus').code, 'API_ENDPOINT_NOT_REDIRECTABLE');
  assert.equal(validateOutboundRedirectUrl('https://www.expedia.com/Jaipur-Hotels.h12345.Hotel-Information', 'expedia_redirect').valid, true);

  // Missing outbound URL on click endpoint returns 422 REDIRECT_UNAVAILABLE
  const missingUrlRes = await api('/referrals/click', {
    method: 'POST',
    body: JSON.stringify({
      hotelId: 'hotelbeds__120434',
      providerId: 'hotelbeds',
      providerHotelId: '120434',
      bookingProvider: 'Hotelbeds APItude',
      outboundUrl: null,
      displayedPriceInr: 18646,
    }),
  });
  assert.equal(missingUrlRes.status, 422);
  assert.equal(missingUrlRes.body.code, 'MISSING_OUTBOUND_URL');
  assert.equal(missingUrlRes.body.redirectApproved, false);

  // Unapproved destination domain blocked cleanly with 403
  const blockedDomainRes = await api('/referrals/click', {
    method: 'POST',
    body: JSON.stringify({
      hotelId: 'expedia_rapid__55',
      providerId: 'expedia_rapid',
      providerHotelId: '55',
      bookingProvider: 'Expedia',
      outboundUrl: 'https://untrusted-redirect.attacker.test/steal',
    }),
  });
  assert.equal(blockedDomainRes.status, 403);
  assert.equal(blockedDomainRes.body.code, 'UNAPPROVED_REDIRECT_DOMAIN');

  // 4, 5, 7, 8 & 12. Valid redirect + revalidation (price change, expired offer, timeout) + duplicate click + status endpoint
  const prevReval = HOTEL_ADAPTERS.expedia_rapid.revalidateOffer;
  const prevKey = env.expedia.apiKey;
  const prevSecret = env.expedia.apiSecret;
  try {
    env.expedia.apiKey = 'valid_expedia_test_key';
    env.expedia.apiSecret = 'valid_expedia_test_secret';

    // 4. Expired offer via revalidation
    HOTEL_ADAPTERS.expedia_rapid.revalidateOffer = async () => {
      const e = new Error('Rate expired');
      e.statusCode = 410;
      e.code = 'OFFER_EXPIRED';
      throw e;
    };
    const expiredClick = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        hotelId: 'expedia_rapid__10',
        providerId: 'expedia_rapid',
        providerHotelId: '10',
        offerId: 'INVALID-OR-EXPIRED-KEY',
        bookingProvider: 'Expedia Affiliate',
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
      }),
    });
    assert.equal(expiredClick.status, 410);
    assert.equal(expiredClick.body.code, 'OFFER_EXPIRED');

    // 7. Provider API timeout during revalidation
    HOTEL_ADAPTERS.expedia_rapid.revalidateOffer = async () => {
      const e = new Error('Provider timeout exceeded');
      e.statusCode = 504;
      e.code = 'PROVIDER_UNAVAILABLE';
      throw e;
    };
    const timeoutClick = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        hotelId: 'expedia_rapid__10',
        providerId: 'expedia_rapid',
        providerHotelId: '10',
        offerId: 'RATE-TIMEOUT',
        bookingProvider: 'Expedia Affiliate',
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
      }),
    });
    assert.equal(timeoutClick.status, 504);
    assert.equal(timeoutClick.body.redirectStatus, 'REVALIDATION_FAILED');

    // 5. Price change after revalidation requires confirmation, then succeeds cleanly when confirmPriceChange: true
    HOTEL_ADAPTERS.expedia_rapid.revalidateOffer = async () => ({
      providerId: 'expedia_rapid',
      providerName: 'Expedia',
      providerHotelId: '10',
      offerId: 'RATE-UP',
      roomType: 'Deluxe Room',
      boardType: 'Bed & Breakfast',
      cancellationPolicy: 'Free cancellation',
      totalPrice: 9200,
      normalizedTotalInr: 9200,
      currency: 'INR',
      availabilityStatus: 'AVAILABLE',
      outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
      rateVerified: true,
    });

    const priceChangedRes = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        searchSessionId: 'srch-test-1',
        anonymousSessionId: 'anon-test-1',
        hotelId: 'expedia_rapid__10',
        providerId: 'expedia_rapid',
        providerHotelId: '10',
        offerId: 'RATE-UP',
        bookingProvider: 'Expedia',
        displayedPrice: 8000,
        displayedPriceInr: 8000,
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
        confirmPriceChange: false,
      }),
    });
    assert.equal(priceChangedRes.status, 200);
    assert.equal(priceChangedRes.body.redirectApproved, false);
    assert.equal(priceChangedRes.body.requiresUserConfirmation, true);
    assert.equal(priceChangedRes.body.priceChanged, true);

    const confirmedClick = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        searchSessionId: 'srch-test-1',
        anonymousSessionId: 'anon-test-1',
        hotelId: 'expedia_rapid__10',
        providerId: 'expedia_rapid',
        providerHotelId: '10',
        offerId: 'RATE-UP',
        bookingProvider: 'Expedia',
        displayedPrice: 9200,
        displayedPriceInr: 9200,
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
        confirmPriceChange: true,
      }),
    });
    assert.equal(confirmedClick.status, 201);
    assert.equal(confirmedClick.body.redirectApproved, true);
    assert.equal(confirmedClick.body.redirectStatus, 'REDIRECTED');

    // 9. Duplicate click within 15s returns deduplicated response without double-counting
    const dupClick = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        searchSessionId: 'srch-test-1',
        anonymousSessionId: 'anon-test-1',
        hotelId: 'expedia_rapid__10',
        providerId: 'expedia_rapid',
        providerHotelId: '10',
        offerId: 'RATE-UP',
        bookingProvider: 'Expedia',
        displayedPrice: 9200,
        displayedPriceInr: 9200,
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h10.Hotel-Information',
      }),
    });
    assert.equal(dupClick.status, 200);
    assert.equal(dupClick.body.duplicateClick, true);

    // 12. Referral status lookup confirms non-booking status
    const statusCheck = await api(`/referrals/${confirmedClick.body.referral.id}/status`);
    assert.equal(statusCheck.status, 200);
    assert.equal(statusCheck.body.redirectStatus, 'REDIRECTED');
    assert.equal(statusCheck.body.isConfirmedBooking, false);
    assert.equal(statusCheck.body.confirmedCommission, null);
  } finally {
    HOTEL_ADAPTERS.expedia_rapid.revalidateOffer = prevReval;
    env.expedia.apiKey = prevKey;
    env.expedia.apiSecret = prevSecret;
  }

  // 6 & 8. Unavailable hotel 404 + invalid offer revalidate 400
  const badReval = await api('/hotels/hotelbeds__1/revalidate', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(badReval.status, 400);

  // 10. Unauthorized & forbidden analytics access vs Admin analytics success
  const noAuthStats = await api('/admin/analytics/referrals');
  assert.equal(noAuthStats.status, 401);

  const regularToken = signAccessToken({ id: 'demo-elena-rostova', email: 'elena.rostova@studio-mail.com', role: 'user' });
  const nonAdminStats = await api('/admin/analytics/referrals', {
    headers: { Authorization: `Bearer ${regularToken}` },
  });
  assert.equal(nonAdminStats.status, 403);

  const adminUser = await store.createUser({
    fullName: 'StaySmart Admin',
    email: `admin.${Date.now()}@staysmart.in`,
    hashedPassword: await bcrypt.hash('adminpass123', 10),
    role: 'admin',
  });
  const adminToken = signAccessToken(adminUser);
  const adminStats = await api('/admin/analytics/referrals', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminStats.status, 200);
  assert.equal(adminStats.body.metrics.confirmedBookings, 0);
  assert.equal(adminStats.body.metrics.outboundProviderClicks, 1);

  // 11. Referral database persistence failure surfaces 503 cleanly
  const prevCreateRef = store.createReferral;
  try {
    store.createReferral = async () => {
      throw new Error('Simulated DB outage');
    };
    const dbFailClick = await api('/referrals/click', {
      method: 'POST',
      body: JSON.stringify({
        searchSessionId: 'srch-db-fail',
        anonymousSessionId: 'anon-db-fail',
        hotelId: 'expedia_redirect__999',
        providerId: 'expedia_redirect',
        providerHotelId: '999',
        bookingProvider: 'Expedia Redirect',
        outboundUrl: 'https://www.expedia.com/Hotel-Search?hotelId=999',
      }),
    });
    assert.equal(dbFailClick.status, 503);
    assert.equal(dbFailClick.body.code, 'REFERRAL_PERSISTENCE_FAILED');
  } finally {
    store.createReferral = prevCreateRef;
  }
});

test('Phase 4: Modular AI intent parser (all 8 prompt styles), anti-hallucination validator, DPDP personalization & multi-turn chat', async () => {
  // 1. Intent extraction across all 8 required prompt patterns
  const p1 = parseTravelIntent('Find a hotel in Jaipur under ₹3,000 per night.');
  assert.equal(p1.destination, 'Jaipur, Rajasthan, India');
  assert.equal(p1.maxNightlyBudgetInr, 3000);
  assert.equal(p1.propertyType, 'hotel');

  const p2 = parseTravelIntent('I need a hostel in Goa near the beach.');
  assert.equal(p2.destination, 'Goa, India');
  assert.equal(p2.propertyType, 'hostel');
  assert.equal(p2.stayType, 'Hostels');
  assert.equal(p2.landmark, 'beach');

  const p3 = parseTravelIntent('Find a family-friendly hotel in Manali with breakfast.');
  assert.equal(p3.destination, 'Manali, Himachal Pradesh, India');
  assert.equal(p3.mealPlan, 'BB');
  assert.ok(p3.children >= 1);
  assert.ok(p3.preferredFacilities.includes('breakfast'));

  const p4 = parseTravelIntent('Show me budget hotels in Mumbai with free cancellation.');
  assert.equal(p4.destination, 'Mumbai, Maharashtra, India');
  assert.equal(p4.cancellationPolicy, 'free_cancellation');
  assert.ok(p4.maxNightlyBudgetInr > 0);

  const p5 = parseTravelIntent('I am travelling with four friends. Find a property with suitable accommodation.');
  assert.equal(p5.adults, 5);
  assert.ok(p5.rooms >= 2);

  const p6 = parseTravelIntent('Compare the best three hotels in Udaipur.');
  assert.equal(p6.destination, 'Udaipur, Rajasthan, India');
  assert.equal(p6.intent, 'compare');
  assert.equal(p6.compareCount, 3);

  const p7 = parseTravelIntent('Find a hotel near the airport for one night.');
  assert.equal(p7.landmark, 'airport');
  assert.equal(p7.nights, 1);

  const p8 = parseTravelIntent('I want a luxury hotel with a swimming pool and a good guest rating.');
  assert.ok(p8.minStarRating >= 4);
  assert.ok(p8.minGuestRating >= 8);
  assert.ok(p8.preferredFacilities.includes('pool'));

  // 2. Anti-hallucination validator strips fake hotelIds and overwrites LLM numbers with verified backend truth
  const verifiedSample = [
    normalizeHotelRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-UDA-1',
      hotelName: 'Verified Lake View Palace',
      city: 'Udaipur',
      country: 'India',
      starRating: 4,
      guestRating: 9.0,
      guestRatingScale: 10,
      guestRatingSource: 'Verified Reviews',
      amenities: ['Swimming Pool', 'Breakfast', 'Free Wi-Fi'],
      lowestTotalInr: 14500,
      lowestNightlyInr: 7250,
      distanceFromCenterKm: 1.4,
      offers: [{ offerId: 'O1', totalInr: 14500, redirectEligible: false }],
    }),
  ];
  verifiedSample[0].lowestTotalInr = 14500;
  verifiedSample[0].lowestNightlyInr = 7250;

  const { validated, rejectedHallucinatedIds } = validateAiRecommendations(
    [
      { hotelId: 'fake__999', lowestTotalInr: 1000, reasoning: 'Invented property' },
      { hotelId: 'hotelbeds__HB-UDA-1', lowestTotalInr: 99, guestRating: 10, reasoning: 'Real verified property' },
    ],
    verifiedSample
  );
  assert.deepEqual(rejectedHallucinatedIds, ['fake__999']);
  assert.equal(validated.length, 1);
  assert.equal(validated[0].hotelId, 'hotelbeds__HB-UDA-1');
  assert.equal(validated[0].lowestTotalInr, 14500);
  assert.equal(validated[0].guestRating, 9.0);
  assert.equal(validated[0].redirectEligible, false);

  // 3. DPDP Personalization strictly respects consent
  const anonPers = await getConsentedPersonalization(null);
  assert.equal(anonPers.consented, false);
  const noConsentPers = await getConsentedPersonalization({ id: 'u-no-consent', dpdpConsentAt: null });
  assert.equal(noConsentPers.consented, false);
  const consentedPers = await getConsentedPersonalization({
    id: 'demo-elena-rostova',
    dpdpConsentAt: '2026-01-01T00:00:00.000Z',
    profile: { preferredCurrency: 'INR', preferredDestinations: ['Udaipur'], budgetPreferences: { maxPriceInr: 6000 } },
  });
  assert.equal(consentedPers.consented, true);
  assert.equal(consentedPers.profileSummary.budgetMaxInr, 6000);

  // 4. Capabilities endpoint + Multi-turn chat carry-over & per-user conversation isolation
  const caps = await api('/ai/capabilities');
  assert.equal(caps.status, 200);
  assert.equal(caps.body.config.strictInventoryValidation, true);
  assert.equal(caps.body.config.multiTurnMemory, true);

  const prevProviders = [...env.hotelProviders];
  const prevConfigured = HOTEL_ADAPTERS.hotelbeds.isConfigured;
  const prevSearch = HOTEL_ADAPTERS.hotelbeds.searchHotels;
  clearSearchCache();
  env.hotelProviders = ['hotelbeds'];
  HOTEL_ADAPTERS.hotelbeds.isConfigured = () => true;
  HOTEL_ADAPTERS.hotelbeds.searchHotels = async ({ destination, checkIn, checkOut }) => [
    normalizeHotelRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-U-10',
      hotelName: 'Verified Pichola Courtyard',
      city: destination.split(',')[0],
      country: 'India',
      starRating: 4,
      guestRating: 8.8,
      guestRatingScale: 10,
      guestRatingSource: 'Verified Reviews',
      amenities: ['Breakfast', 'Swimming Pool'],
      latitude: 24.5854,
      longitude: 73.7125,
      offers: [
        normalizeOfferRecord({
          providerId: 'hotelbeds',
          providerHotelId: 'HB-U-10',
          offerId: 'RATE-1',
          roomType: 'Deluxe Room',
          boardCode: 'BB',
          boardType: 'Bed & Breakfast',
          checkIn,
          checkOut,
          basePrice: 5400,
          taxes: 600,
          totalPrice: 6000,
          currency: 'INR',
          isFreeCancellation: true,
          rateVerified: true,
        }),
      ],
    }),
    normalizeHotelRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-U-20',
      hotelName: 'Verified Fateh Sagar Inn',
      city: destination.split(',')[0],
      country: 'India',
      starRating: 3,
      guestRating: 8.4,
      guestRatingScale: 10,
      guestRatingSource: 'Verified Reviews',
      amenities: ['Free Wi-Fi'],
      latitude: 24.59,
      longitude: 73.7,
      offers: [
        normalizeOfferRecord({
          providerId: 'hotelbeds',
          providerHotelId: 'HB-U-20',
          offerId: 'RATE-2',
          roomType: 'Standard Room',
          boardCode: 'RO',
          boardType: 'Room Only',
          checkIn,
          checkOut,
          basePrice: 4000,
          taxes: 500,
          totalPrice: 4500,
          currency: 'INR',
          isFreeCancellation: false,
          rateVerified: true,
        }),
      ],
    }),
  ];

  try {
    const userAToken = signAccessToken({ id: 'demo-elena-rostova', email: 'elena.rostova@studio-mail.com', role: 'user' });
    const userBToken = signAccessToken({ id: 'demo-other-user', email: 'other@studio-mail.com', role: 'user' });

    const turn1 = await api('/ai/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAToken}` },
      body: JSON.stringify({ message: 'Compare the best three hotels in Udaipur' }),
    });
    assert.equal(turn1.status, 200);
    assert.ok(turn1.body.conversationId);
    assert.equal(turn1.body.extractedRequirements.destination, 'Udaipur, Rajasthan, India');
    assert.equal(turn1.body.comparisonMatrix.length, 2);
    assert.equal(turn1.body.recommendations.every((r) => r.hotelId.startsWith('hotelbeds__')), true);

    // Follow-up inherits destination "Udaipur" while refining filter to "with breakfast"
    const turn2 = await api('/ai/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAToken}` },
      body: JSON.stringify({
        conversationId: turn1.body.conversationId,
        message: 'Only show options with breakfast',
      }),
    });
    assert.equal(turn2.status, 200);
    assert.equal(turn2.body.extractedRequirements.destination, 'Udaipur, Rajasthan, India');
    assert.equal(turn2.body.extractedRequirements.mealPlan, 'BB');
    assert.equal(turn2.body.recommendations.length, 1);
    assert.equal(turn2.body.recommendations[0].hotelId, 'hotelbeds__HB-U-10');

    // Cross-user isolation blocks user B from reading or hijacking user A's thread
    const blockedGet = await api(`/ai/conversations/${turn1.body.conversationId}`, {
      headers: { Authorization: `Bearer ${userBToken}` },
    });
    assert.equal(blockedGet.status, 403);

    const ownerGet = await api(`/ai/conversations/${turn1.body.conversationId}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(ownerGet.status, 200);
    assert.equal(ownerGet.body.messages.length, 4);
  } finally {
    HOTEL_ADAPTERS.hotelbeds.isConfigured = prevConfigured;
    HOTEL_ADAPTERS.hotelbeds.searchHotels = prevSearch;
    env.hotelProviders = prevProviders;
    clearSearchCache();
  }
});

test('Checkpoint 2: Auth token rotation/revocation, referral ownership, and grounded conversational AI validator', async () => {
  // 1. Auth refresh rotation & server-side logout revocation
  const email = `sec.${Date.now()}@staysmart.in`;
  const reg = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Security Auditor',
      email,
      password: 'StrongPassword123!',
      phoneNumber: '+91 9811122334',
    }),
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.body.token);
  assert.ok(reg.body.refreshToken);

  const meOk = await api('/auth/me', {
    headers: { Authorization: `Bearer ${reg.body.token}` },
  });
  assert.equal(meOk.status, 200);

  const refreshed = await api('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: reg.body.refreshToken }),
  });
  assert.equal(refreshed.status, 200);
  assert.ok(refreshed.body.token);
  assert.ok(refreshed.body.refreshToken);
  assert.notEqual(refreshed.body.refreshToken, reg.body.refreshToken);

  // Reusing rotated refresh token must fail cleanly
  const replayRefresh = await api('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: reg.body.refreshToken }),
  });
  assert.equal(replayRefresh.status, 401);
  assert.equal(replayRefresh.body.code, 'TOKEN_REVOKED');

  // Logging out revokes both the active access token and refresh token
  const logoutRes = await api('/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${refreshed.body.token}` },
    body: JSON.stringify({ refreshToken: refreshed.body.refreshToken }),
  });
  assert.equal(logoutRes.status, 200);

  const afterLogoutMe = await api('/auth/me', {
    headers: { Authorization: `Bearer ${refreshed.body.token}` },
  });
  assert.equal(afterLogoutMe.status, 401);
  assert.equal(afterLogoutMe.body.code, 'TOKEN_REVOKED');

  // 2. Owned referral status check blocks other users
  const ownerLogin = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'StrongPassword123!' }),
  });
  assert.equal(ownerLogin.status, 200);
  const ownedRef = await store.createReferral({
    userId: ownerLogin.body.user.id,
    hotelId: 'expedia_rapid__501',
    providerId: 'expedia_rapid',
    providerHotelId: '501',
    bookingProvider: 'Expedia',
    outboundUrl: 'https://www.expedia.com/Hotel.h501',
    redirectStatus: 'REDIRECTED',
  });
  const otherUserToken = signAccessToken({ id: 'other-user-id', email: 'other@staysmart.in', role: 'user' });
  const deniedRef = await api(`/referrals/${ownedRef.id}/status`, {
    headers: { Authorization: `Bearer ${otherUserToken}` },
  });
  assert.equal(deniedRef.status, 403);
  const allowedRef = await api(`/referrals/${ownedRef.id}/status`, {
    headers: { Authorization: `Bearer ${ownerLogin.body.token}` },
  });
  assert.equal(allowedRef.status, 200);

  // 3. Grounded conversational LLM validator (Phase C4) rejects unverified prose and keeps factual prose
  const verifiedHotel = normalizeHotelRecord({
    providerId: 'expedia_rapid',
    providerHotelId: 'EXP-77',
    hotelName: 'Verified Lake Palace',
    city: 'Udaipur',
    country: 'India',
    starRating: 4,
    guestRating: 9.1,
    guestRatingScale: 10,
    lowestTotalInr: 12000,
    lowestNightlyInr: 6000,
    offers: [
      normalizeOfferRecord({
        providerId: 'expedia_rapid',
        providerHotelId: 'EXP-77',
        offerId: 'R-EXP',
        roomType: 'Suite',
        checkIn: '2027-06-10',
        checkOut: '2027-06-12',
        basePrice: 10000,
        taxes: 2000,
        totalPrice: 12000,
        currency: 'INR',
        outboundUrl: 'https://www.expedia.com/Udaipur.h77',
        redirectEligible: true,
      }),
    ],
  });
  verifiedHotel.lowestTotalInr = 12000;
  verifiedHotel.lowestNightlyInr = 6000;

  const fallbackText = 'Verified summary: Verified Lake Palace costs ₹12,000 total.';
  const opts = {
    verifiedHotels: [verifiedHotel],
    verifiedPlaces: [],
    extracted: { maxNightlyBudgetInr: 7000 },
    fallbackSummary: fallbackText,
  };

  assert.equal(validateConversationalReply('Your booking confirmed at StaySmart!', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Book at https://evil.example/pay', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Verified Lake Palace is ₹1,450 total.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Rated 9.9/10 by guests.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Consider Moonlight Mirage Resort in Udaipur.', opts).validation.passed, false);

  const validProse = validateConversationalReply(
    'Verified Lake Palace (4-star, guest rating 9.1/10) is available for ₹12,000 total (₹6,000 per night). View offer at https://www.expedia.com/Udaipur.h77',
    opts
  );
  assert.equal(validProse.validation.passed, true);
  assert.equal(validProse.validation.replacedWithDeterministicSummary, false);

  // 4. Placeholder AI keys & unsupported AI_PROVIDER safely remain deterministic fallback
  const prevAiProvider = env.aiProvider;
  const prevGeminiKey = env.geminiApiKey;
  const prevOpenAiKey = env.openaiApiKey;
  try {
    env.aiProvider = 'gemini';
    env.geminiApiKey = 'your_gemini_key';
    assert.equal(new GeminiAdapter().isConfigured(), false);
    assert.equal(getAiProviderStatus().isFallback, true);

    env.aiProvider = 'openai';
    env.openaiApiKey = 'placeholder_openai';
    assert.equal(new OpenAIAdapter().isConfigured(), false);
    assert.equal(getAiProviderStatus().isFallback, true);

    env.aiProvider = 'unsupported_llm';
    const capsWarn = getAiCapabilities();
    assert.equal(capsWarn.isFallback, true);
    assert.ok(capsWarn.configWarning);
  } finally {
    env.aiProvider = prevAiProvider;
    env.geminiApiKey = prevGeminiKey;
    env.openaiApiKey = prevOpenAiKey;
  }
});

test('Checkpoint 3: Detail Zod validation, circuit breaker isolation, hostel dorm schema & 300m nearby verified stays', async () => {
  // 1. Zod validation on /hotels/:id and /hotels/:id/prices rejects bad dates & past check-in
  const badDetail = await api('/hotels/hotelbeds__1?checkIn=not-a-date');
  assert.equal(badDetail.status, 400);
  assert.equal(badDetail.body.code, 'VALIDATION_ERROR');

  const pastDetail = await api('/hotels/hotelbeds__1/prices?checkIn=2020-01-01&checkOut=2020-01-03');
  assert.equal(pastDetail.status, 400);
  assert.equal(pastDetail.body.code, 'VALIDATION_ERROR');

  // 2. Per-provider circuit breaker opens after threshold & isolates failure from sibling providers
  resetProviderCircuits();
  try {
    recordProviderFailure('amadeus', 'PROVIDER_UNAVAILABLE', { threshold: 2, cooldownMs: 10000 });
    assert.equal(getProviderCircuitStatus('amadeus').state, 'CLOSED');
    recordProviderFailure('amadeus', 'PROVIDER_UNAVAILABLE', { threshold: 2, cooldownMs: 10000 });
    assert.equal(getProviderCircuitStatus('amadeus').state, 'OPEN');
    assert.throws(() => assertCircuitClosed('amadeus'), (err) => err.code === 'CIRCUIT_OPEN');

    const isolatedSearch = await searchVerifiedHotels(
      { destination: 'Jaipur, Rajasthan, India', checkIn: '2027-07-10', checkOut: '2027-07-12', guests: 2, rooms: 1 },
      [
        {
          name: 'amadeus',
          displayName: 'Amadeus Hotel API',
          isConfigured: () => true,
          getCapabilities: () => new AmadeusHotelAdapter().getCapabilities(),
          searchHotels: async () => {
            assertCircuitClosed('amadeus');
            return [];
          },
        },
        {
          name: 'hotelbeds',
          displayName: 'Hotelbeds APItude',
          isConfigured: () => true,
          getCapabilities: () => new HotelbedsAdapter().getCapabilities(),
          searchHotels: async () => [
            normalizeHotelRecord({
              providerId: 'hotelbeds',
              providerHotelId: 'HB-ISO-1',
              hotelName: 'Verified Healthy Jaipur Hotel',
              city: 'Jaipur',
              country: 'India',
              latitude: 26.9125,
              longitude: 75.7874,
              offers: [
                normalizeOfferRecord({
                  providerId: 'hotelbeds',
                  providerHotelId: 'HB-ISO-1',
                  offerId: 'R-ISO-1',
                  checkIn: '2027-07-10',
                  checkOut: '2027-07-12',
                  totalPrice: 6400,
                  basePrice: 5800,
                  taxes: 600,
                  currency: 'INR',
                }),
              ],
            }),
          ],
        },
      ]
    );
    assert.equal(isolatedSearch.hotels.length, 1);
    assert.equal(isolatedSearch.providerErrors.length, 1);
    assert.equal(isolatedSearch.providerErrors[0].code, 'CIRCUIT_OPEN');
  } finally {
    resetProviderCircuits();
  }

  // 3. Expedia conservative dorm capability + star/guest split & hostel dorm offer fields
  const exp = new ExpediaRapidAdapter();
  assert.equal(exp.getCapabilities().supportsDormBeds, false);
  const expNormalized = exp.normalizeAvailabilityResponse(
    [
      {
        property_id: 'EXP-99',
        rooms: [
          {
            room_name: 'Private Hostel Room',
            rates: [
              {
                id: 'ER1',
                available_rooms: 2,
                refundable: true,
                occupancy_pricing: {
                  2: {
                    totals: {
                      inclusive: { request_currency: { value: '3200', currency: 'INR' } },
                      exclusive: { request_currency: { value: '2800', currency: 'INR' } },
                    },
                  },
                },
              },
            ],
          },
        ],
      },
    ],
    {
      'EXP-99': {
        name: 'Backpacker Hub',
        ratings: {
          property: { rating: '3.0', type: 'Expedia Property Rating' },
          guest: { overall: '8.7', count: 145 },
        },
      },
    },
    { destination: 'Goa', checkIn: '2027-07-10', checkOut: '2027-07-12', guests: 2, rooms: 1 }
  );
  assert.equal(expNormalized[0].starRating, 3);
  assert.equal(expNormalized[0].guestRating, 8.7);
  assert.equal(expNormalized[0].reviewCount, 145);

  const dormOffer = normalizeOfferRecord({
    providerId: 'hostel_specialist',
    providerHotelId: 'HS-1',
    offerId: 'D1',
    roomType: '4-Bed Female Dorm',
    roomCategory: 'female_dorm',
    occupancyBasis: 'per_bed',
    checkIn: '2027-07-10',
    checkOut: '2027-07-12',
    basePrice: 800,
    taxes: 96,
    totalPrice: 896,
    currency: 'INR',
  });
  assert.equal(dormOffer.genderRestriction, 'female_only');
  assert.equal(dormOffer.availableBeds, null);
  assert.equal(dormOffer.bathroomType, null);
  assert.equal(dormOffer.pricePerBedInr, 896);
  assert.equal(dormOffer.pricePerRoomInr, null);

  // 4. Verified nearby stays within 300m returned separately from Google Places POIs
  const prevProviders = [...env.hotelProviders];
  const prevConfigured = HOTEL_ADAPTERS.hotelbeds.isConfigured;
  const prevSearch = HOTEL_ADAPTERS.hotelbeds.searchHotels;
  clearSearchCache();
  env.hotelProviders = ['hotelbeds'];
  HOTEL_ADAPTERS.hotelbeds.isConfigured = () => true;
  HOTEL_ADAPTERS.hotelbeds.searchHotels = async () => [
    normalizeHotelRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-ANCHOR',
      hotelName: 'Anchor Heritage Hotel',
      city: 'Jaipur',
      country: 'India',
      latitude: 26.9124,
      longitude: 75.7873,
      offers: [
        normalizeOfferRecord({
          providerId: 'hotelbeds',
          providerHotelId: 'HB-ANCHOR',
          offerId: 'A1',
          checkIn: '2027-08-01',
          checkOut: '2027-08-03',
          totalPrice: 8000,
          currency: 'INR',
        }),
      ],
    }),
    normalizeHotelRecord({
      providerId: 'hotelbeds',
      providerHotelId: 'HB-NEAR-200M',
      hotelName: 'Nearby Courtyard Hostel (~200m)',
      propertyType: 'hostel',
      city: 'Jaipur',
      country: 'India',
      latitude: 26.914, // ~178 m north
      longitude: 75.7873,
      offers: [
        normalizeOfferRecord({
          providerId: 'hotelbeds',
          providerHotelId: 'HB-NEAR-200M',
          offerId: 'N1',
          checkIn: '2027-08-01',
          checkOut: '2027-08-03',
          totalPrice: 3600,
          currency: 'INR',
        }),
      ],
    }),
  ];
  try {
    await searchVerifiedHotels({
      destination: 'Jaipur, Rajasthan, India',
      checkIn: '2027-08-01',
      checkOut: '2027-08-03',
      guests: 2,
      rooms: 1,
    });
    const nearbyRes = await api('/ai/nearby-recommendations', {
      method: 'POST',
      body: JSON.stringify({ hotelId: 'hotelbeds__HB-ANCHOR', radius: 300, category: 'stays' }),
    });
    assert.equal(nearbyRes.status, 200);
    assert.ok(nearbyRes.body.stays.length >= 1);
    assert.equal(nearbyRes.body.stays[0].hotelId, 'hotelbeds__HB-NEAR-200M');
    assert.equal(
      nearbyRes.body.stays.every(
        (s) => s.hotelId !== 'hotelbeds__HB-ANCHOR' && s.distanceMetres <= 300 && s.isVerifiedStay === true
      ),
      true
    );
  } finally {
    HOTEL_ADAPTERS.hotelbeds.isConfigured = prevConfigured;
    HOTEL_ADAPTERS.hotelbeds.searchHotels = prevSearch;
    env.hotelProviders = prevProviders;
    clearSearchCache();
  }
});

test('Checkpoint 4: Persistent conversation restart survival/pagination/expiry & DPDP consent withdrawal', async () => {
  // 1. Register user opting OUT of DPDP AI personalization initially
  const email = `dpdp.${Date.now()}@staysmart.in`;
  const regOut = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Privacy User',
      email,
      password: 'Password1234!',
      dpdpConsent: false,
    }),
  });
  assert.equal(regOut.status, 201);
  assert.equal(regOut.body.user.dpdpConsentAt, null);

  // Without DPDP consent, chat assistant disables personalization and creates persistent conversation
  const chat1 = await api('/ai/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ message: 'Find a hotel in Jaipur under ₹3,000 per night' }),
  });
  assert.equal(chat1.status, 200);
  assert.equal(chat1.body.personalizationApplied, false);
  const convId = chat1.body.conversationId;

  // Follow-up on same conversation
  const chat2 = await api('/ai/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ conversationId: convId, message: 'With breakfast please' }),
  });
  assert.equal(chat2.status, 200);

  // Simulate new server instance (e.g. backend restart backed by store/DB) & test paginated retrieval
  const freshApp = createApp();
  const freshServer = http.createServer(freshApp);
  await new Promise((resolve) => freshServer.listen(0, '127.0.0.1', resolve));
  try {
    const freshPort = freshServer.address().port;
    const pagedRes = await fetch(
      `http://127.0.0.1:${freshPort}/api/v1/ai/conversations/${convId}?page=1&limit=2`,
      { headers: { Authorization: `Bearer ${regOut.body.token}` } }
    );
    const pagedJson = await pagedRes.json();
    assert.equal(pagedRes.status, 200);
    assert.equal(pagedJson.messages.length, 2);
    assert.equal(pagedJson.pagination.totalMessages, 4);
    assert.equal(pagedJson.pagination.totalPages, 2);

    // Other user remains blocked on fresh server instance too
    const intruderToken = signAccessToken({ id: 'intruder-user', email: 'intruder@staysmart.in', role: 'user' });
    const intruderRes = await fetch(
      `http://127.0.0.1:${freshPort}/api/v1/ai/conversations/${convId}`,
      { headers: { Authorization: `Bearer ${intruderToken}` } }
    );
    assert.equal(intruderRes.status, 403);
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }

  // Expired conversation auto-prunes to 404
  const expiredConv = await store.createOrGetConversation('conv_expired_test', regOut.body.user.id, {
    ttlMs: -5000,
  });
  assert.ok(expiredConv.id);
  const expiredSnap = await store.getConversationSnapshot('conv_expired_test', regOut.body.user.id);
  assert.equal(expiredSnap, null);

  // 2. Grant & withdraw DPDP consent via PUT /users/profile without deleting account
  const grantRes = await api('/users/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ dpdpConsent: true }),
  });
  assert.equal(grantRes.status, 200);
  assert.ok(grantRes.body.user.dpdpConsentAt);

  const chatConsented = await api('/ai/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ message: 'Find a hotel in Goa' }),
  });
  assert.equal(chatConsented.status, 200);
  assert.equal(chatConsented.body.personalizationApplied, true);

  const revokeRes = await api('/users/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ dpdpConsent: false }),
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.body.user.dpdpConsentAt, null);

  const chatRevoked = await api('/ai/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${regOut.body.token}` },
    body: JSON.stringify({ message: 'Find a hotel in Goa' }),
  });
  assert.equal(chatRevoked.status, 200);
  assert.equal(chatRevoked.body.personalizationApplied, false);
});

test('Phase 5 Step 1: AI reasoning validation, expanded factual claims (amenities/distance/cancellation/dorm/provider) & redirectEligible consistency', async () => {
  // 1. Multi-offer hotel where offers[0] is non-redirectable (Hotelbeds wholesale) and offers[1] IS redirectable (Expedia affiliate)
  const multiOfferHotel = normalizeHotelRecord({
    providerId: 'hotelbeds',
    providerHotelId: 'HB-MULTI-1',
    hotelName: 'Verified Rajputana Heritage',
    city: 'Jaipur',
    country: 'India',
    distanceFromCenterKm: 2.5,
    amenities: ['Free Wi-Fi'],
    starRating: 3,
    guestRating: 8.5,
    guestRatingScale: 10,
    sources: [
      { providerId: 'hotelbeds', providerName: 'Hotelbeds', providerHotelId: 'HB-MULTI-1' },
      { providerId: 'expedia_rapid', providerName: 'Expedia', providerHotelId: 'EXP-MULTI-1' },
    ],
    offers: [
      normalizeOfferRecord({
        providerId: 'hotelbeds',
        providerHotelId: 'HB-MULTI-1',
        offerId: 'HB-RATE-1',
        roomType: 'Standard Room',
        boardCode: 'RO',
        boardType: 'Room Only',
        checkIn: '2027-09-10',
        checkOut: '2027-09-12',
        basePrice: 5000,
        taxes: 500,
        totalPrice: 5500,
        currency: 'INR',
        isFreeCancellation: false,
        cancellationPolicy: 'Non-refundable',
        outboundUrl: null,
        redirectEligible: false,
      }),
      normalizeOfferRecord({
        providerId: 'expedia_rapid',
        providerHotelId: 'EXP-MULTI-1',
        offerId: 'EXP-RATE-1',
        roomType: 'Deluxe Room',
        boardCode: 'RO',
        boardType: 'Room Only',
        checkIn: '2027-09-10',
        checkOut: '2027-09-12',
        basePrice: 5400,
        taxes: 600,
        totalPrice: 6000,
        currency: 'INR',
        isFreeCancellation: false,
        cancellationPolicy: 'Non-refundable',
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h999.Hotel-Information',
        redirectEligible: true,
      }),
    ],
  });
  multiOfferHotel.lowestTotalInr = 5500;
  multiOfferHotel.lowestNightlyInr = 2750;
  multiOfferHotel.hasFreeCancellation = false;

  // Issue 3: redirectEligible MUST match actual non-null outboundUrl even when offers[0] lacks outboundUrl
  // Issue 1: AI recommendation reasoning with unsupported amenity ("swimming pool") or false price MUST be sanitized
  const { validated, replacedReasoningCount } = validateAiRecommendations(
    [
      {
        hotelId: 'hotelbeds__HB-MULTI-1',
        reasoning: 'Includes a luxury swimming pool, free cancellation, and rates at ₹1,999!',
      },
    ],
    [multiOfferHotel]
  );
  assert.equal(validated.length, 1);
  assert.equal(validated[0].redirectEligible, true);
  assert.equal(validated[0].outboundUrl, 'https://www.expedia.com/Jaipur-Hotels.h999.Hotel-Information');
  assert.equal(validated[0].reasoningValidated, false);
  assert.equal(replacedReasoningCount, 1);
  assert.ok(!validated[0].reasoning.includes('₹1,999'));
  assert.ok(validated[0].reasoning.includes('Verified Rajputana Heritage') || validated[0].reasoning.includes('5,500'));

  // Preserves genuine factual reasoning when every claim matches verified data
  const { validated: validRecs } = validateAiRecommendations(
    [
      {
        hotelId: 'hotelbeds__HB-MULTI-1',
        reasoning: 'Verified Rajputana Heritage is 2.5 km from center at ₹5,500 total with Free Wi-Fi via Hotelbeds.',
      },
    ],
    [multiOfferHotel]
  );
  assert.equal(validRecs[0].reasoningValidated, true);

  // Issue 2: Expanded factual claim validation in conversational replies
  const comparisonOnlyHotel = normalizeHotelRecord({
    providerId: 'hotelbeds',
    providerHotelId: 'HB-CMP-1',
    hotelName: 'Verified Haveli Stay',
    city: 'Jaipur',
    country: 'India',
    distanceFromCenterKm: 3.0,
    amenities: ['Free Wi-Fi'],
    offers: [
      normalizeOfferRecord({
        providerId: 'hotelbeds',
        providerHotelId: 'HB-CMP-1',
        offerId: 'R-CMP',
        checkIn: '2027-09-10',
        checkOut: '2027-09-12',
        basePrice: 4000,
        taxes: 400,
        totalPrice: 4400,
        currency: 'INR',
        isFreeCancellation: false,
        cancellationPolicy: 'Non-refundable',
        outboundUrl: null,
      }),
    ],
  });
  comparisonOnlyHotel.lowestTotalInr = 4400;
  comparisonOnlyHotel.lowestNightlyInr = 2200;
  comparisonOnlyHotel.hasFreeCancellation = false;

  const opts = {
    verifiedHotels: [comparisonOnlyHotel],
    verifiedPlaces: [],
    extracted: {},
    fallbackSummary: 'Verified Haveli Stay: ₹4,400 total (non-refundable).',
  };

  assert.equal(validateConversationalReply('Verified Haveli Stay has a swimming pool.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Verified Haveli Stay offers free breakfast.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Verified Haveli Stay is only 0.2 km from the center.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Verified Haveli Stay includes free cancellation.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Book a female-only dorm at Verified Haveli Stay (4 beds available).', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Use the direct provider booking link to book Verified Haveli Stay.', opts).validation.passed, false);
  assert.equal(validateConversationalReply('Compare Verified Haveli Stay live rates on Booking.com.', opts).validation.passed, false);

  const okReply = validateConversationalReply(
    'Verified Haveli Stay via Hotelbeds is 3 km from center at ₹4,400 total with Free Wi-Fi.',
    opts
  );
  assert.equal(okReply.validation.passed, true);
});

test('Phase 5 Step 2: Live DB health state checks, production fallback refusal & DATABASE_URL validation', async () => {
  assert.equal(hasConfiguredDatabaseUrl(''), false);
  assert.equal(hasConfiguredDatabaseUrl('postgresql://postgres:your_password@localhost:5432/staysmart'), false);
  assert.equal(hasConfiguredDatabaseUrl('postgresql://user:strong_pass@db.example:5432/staysmart'), true);

  // Production MUST reject missing or failing DATABASE_URL without falling back to dev store
  await assert.rejects(
    () => initializeDatabase({ databaseUrl: '', isProd: true }),
    /cannot fall back/i
  );
  await assert.rejects(
    () =>
      initializeDatabase({
        databaseUrl: 'postgresql://user:strong_pass@db.example:5432/staysmart',
        isProd: true,
        client: {
          $connect: async () => {
            throw new Error('ECONNREFUSED');
          },
        },
      }),
    /Refusing silent in-memory fallback/i
  );

  // checkDatabaseHealth reflects live ping rather than static startup state
  const healthy = await checkDatabaseHealth({
    databaseUrl: 'postgresql://user:strong_pass@db.example:5432/staysmart',
    isProd: false,
    client: { $queryRaw: async () => [{ '?column?': 1 }] },
  });
  assert.equal(healthy.connected, true);
  assert.equal(healthy.state, 'connected');
  assert.equal(healthy.mode, 'postgresql');

  const broken = await checkDatabaseHealth({
    databaseUrl: 'postgresql://user:strong_pass@db.example:5432/staysmart',
    isProd: false,
    client: {
      $queryRaw: async () => {
        throw new Error('Connection terminated');
      },
    },
  });
  assert.equal(broken.connected, false);
  assert.equal(broken.state, 'disconnected');

  // Re-initialize default dev-fallback state cleanly before /health check
  await initializeDatabase({ databaseUrl: '', isProd: false });
  const healthRes = await api('/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.body.database.state, 'dev-fallback');
  assert.equal(healthRes.body.database.connected, false);
});

test('Inventory Investigation: Half-open circuit recovery, 4xx non-tripping, timeout/DNS/network taxonomy & empty vs LLM separation', async () => {
  resetProviderCircuits();
  try {
    // 1. Client 400 validation errors NEVER trip the provider circuit breaker
    await assert.rejects(
      () =>
        requestWithRetry(
          { method: 'GET', url: 'http://127.0.0.1:1/bad-adapter-call', adapter: () => Promise.reject({ response: { status: 400, data: { error: 'Invalid date range' } } }) },
          { providerId: 'hotelbeds', maxRetries: 0 }
        ),
      (err) => err.code === 'PROVIDER_INVALID_REQUEST' && err.statusCode === 400
    );
    assert.equal(getProviderCircuitStatus('hotelbeds').state, 'CLOSED');
    assert.equal(getProviderCircuitStatus('hotelbeds').consecutiveFailures, 0);

    // 2. Timeouts (ETIMEDOUT) and DNS (ENOTFOUND) classify distinctly
    await assert.rejects(
      () =>
        requestWithRetry(
          { method: 'GET', url: 'http://127.0.0.1:1/t', adapter: () => Promise.reject({ code: 'ETIMEDOUT', message: 'timeout of 8000ms exceeded' }) },
          { providerId: 'hotelbeds', maxRetries: 0 }
        ),
      (err) => err.code === 'PROVIDER_TIMEOUT' && err.statusCode === 504
    );
    await assert.rejects(
      () =>
        requestWithRetry(
          { method: 'GET', url: 'http://127.0.0.1:1/dns', adapter: () => Promise.reject({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND api.test.hotelbeds.com' }) },
          { providerId: 'hotelbeds', maxRetries: 0 }
        ),
      (err) => err.code === 'PROVIDER_DNS_FAILED' && err.statusCode === 503
    );

    // 3. Circuit opens on 3rd transient failure, surfaces lastErrorCode, transitions HALF_OPEN after cooldown & closes on success
    recordProviderFailure('hotelbeds', 'PROVIDER_RATE_LIMITED', {
      threshold: 3,
      cooldownMs: 25,
      message: 'Quota exceeded',
    });
    assert.equal(getProviderCircuitStatus('hotelbeds').state, 'OPEN');
    assert.throws(
      () => assertCircuitClosed('hotelbeds'),
      (err) => err.code === 'CIRCUIT_OPEN' && err.lastErrorCode === 'PROVIDER_RATE_LIMITED' && /Quota exceeded/.test(err.message)
    );

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(getProviderCircuitStatus('hotelbeds').state, 'HALF_OPEN');

    // First half-open probe acquires lock; concurrent second request sees HALF_OPEN probe in flight
    const probeAcquired = assertCircuitClosed('hotelbeds');
    assert.equal(probeAcquired, true);
    assert.throws(
      () => assertCircuitClosed('hotelbeds'),
      (err) => err.code === 'CIRCUIT_OPEN'
    );

    // Successful recovery resets circuit completely to CLOSED
    recordProviderSuccess('hotelbeds');
    const recoveredStatus = getProviderCircuitStatus('hotelbeds');
    assert.equal(recoveredStatus.state, 'CLOSED');
    assert.equal(recoveredStatus.consecutiveFailures, 0);
    assert.equal(recoveredStatus.lastErrorCode, null);

    // 4. Empty inventory response returns 200 with hotels: [] (distinguished cleanly from provider errors)
    const prevProviders = [...env.hotelProviders];
    const prevConfigured = HOTEL_ADAPTERS.hotelbeds.isConfigured;
    const prevSearch = HOTEL_ADAPTERS.hotelbeds.searchHotels;
    clearSearchCache();
    env.hotelProviders = ['hotelbeds'];
    HOTEL_ADAPTERS.hotelbeds.isConfigured = () => true;
    HOTEL_ADAPTERS.hotelbeds.searchHotels = async () => [];
    try {
      const emptyRes = await api('/hotels/search', {
        method: 'POST',
        body: JSON.stringify({
          destination: 'Jaipur, Rajasthan, India',
          checkIn: '2027-01-02',
          checkOut: '2027-01-05',
          guests: 2,
          rooms: 1,
        }),
      });
      assert.equal(emptyRes.status, 200);
      assert.equal(emptyRes.body.hotels.length, 0);
      assert.equal(emptyRes.body.providerErrors.length, 0);

      // 5. AI chat when inventory succeeds + deterministic parser remains clearly labeled without inventing hotels
      const chatEmpty = await api('/ai/chat', {
        method: 'POST',
        body: JSON.stringify({ message: 'Find a hotel in Jaipur from 2027-01-02 to 2027-01-05 for 2 adults and 1 room' }),
      });
      assert.equal(chatEmpty.status, 200);
      assert.equal(chatEmpty.body.providerUsed, 'deterministic-preference-parser');
      assert.equal(chatEmpty.body.providerError, null);
      assert.equal(chatEmpty.body.recommendations.length, 0);
    } finally {
      HOTEL_ADAPTERS.hotelbeds.isConfigured = prevConfigured;
      HOTEL_ADAPTERS.hotelbeds.searchHotels = prevSearch;
      env.hotelProviders = prevProviders;
      clearSearchCache();
    }
  } finally {
    resetProviderCircuits();
  }
});
