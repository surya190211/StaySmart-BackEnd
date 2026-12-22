/**
 * Separate live integration smoke test for Hotelbeds APItude evaluation credentials.
 * NOT part of `npm test` (which uses mocked fixtures so CI never hits external quotas).
 *
 * Usage:
 *   Configure HOTELBEDS_API_KEY & HOTELBEDS_API_SECRET in backend/.env
 *   Run: npm run test:live
 *
 * Quota safety: Performs at most 1 status probe, 1 destination catalog request,
 * 1 single-night availability search, 1 content enrichment call, and (if a RECHECK
 * or BOOKABLE rate is returned) at most 1 CheckRate verification call.
 */
import assert from 'node:assert/strict';
import { env, validateEnvironment } from '../src/config/env.js';
import { HotelbedsAdapter } from '../src/providers/hotels/hotelbedsAdapter.js';
import { refreshExchangeRates } from '../src/utils/currency.js';

async function runLiveSmokeTest() {
  console.log('=== StaySmart Live Hotelbeds APItude Smoke Test ===');
  const validation = validateEnvironment();
  if (!validation.hasDotEnvFile) {
    console.warn('No backend/.env found; checking process environment variables...');
  }

  const adapter = new HotelbedsAdapter();
  if (!adapter.isConfigured()) {
    console.log(
      'SKIPPED: Valid HOTELBEDS_API_KEY and HOTELBEDS_API_SECRET are not set in backend/.env (or environment).'
    );
    console.log('Set real Hotelbeds credentials and run `npm run test:live` to verify live API calls.');
    process.exit(0);
  }

  console.log(`Target environment: ${adapter.baseUrl} (${env.hotelbeds.env})`);

  const fx = await refreshExchangeRates();
  console.log(`Live FX status: ${fx.ratesPerInr ? `OK (${fx.fxSource}, date ${fx.fxDate})` : `Unavailable (${fx.lastError})`}`);

  console.log('1. Verifying live authentication (/hotel-api/1.0/status)...');
  const status = await adapter.verifyCredentials({ force: true });
  assert.equal(status.operational, true, `Expected operational=true, got ${status.status}: ${status.error || ''}`);
  console.log(`   -> Status: ${status.status} (${status.apiStatus})`);

  const checkInDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const checkOutDate = new Date(Date.now() + 32 * 86400000).toISOString().slice(0, 10);

  console.log(`2. Executing bounded live Hotelbeds search for Jaipur (${checkInDate} -> ${checkOutDate})...`);
  const hotels = await adapter.searchHotels({
    destination: 'Jaipur, Rajasthan, India',
    checkIn: checkInDate,
    checkOut: checkOutDate,
    adults: 2,
    children: 0,
    rooms: 1,
    coordinates: { latitude: 26.9124, longitude: 75.7873 },
  });

  console.log(`   -> Verified properties returned: ${hotels.length}`);
  if (hotels.length > 0) {
    const first = hotels[0];
    console.log(
      `   -> First property: ${first.hotelName} (${first.propertyTypeLabel}, ID: ${first.providerHotelId}, images: ${first.images.length}, offers: ${first.offers.length})`
    );
    const firstOffer = first.offers[0];
    if (firstOffer?.offerId) {
      console.log('3. Validating first offer rateKey via CheckRates...');
      const rechecked = await adapter.revalidateOffer(firstOffer.offerId);
      console.log(
        `   -> Revalidated: ${rechecked.availabilityStatus}, ${rechecked.totalPrice} ${rechecked.currency} (INR: ${rechecked.normalizedTotalInr ?? 'unverified'})`
      );
    }
  }

  console.log('=== Live Hotelbeds smoke test completed cleanly ===');
}

runLiveSmokeTest().catch((err) => {
  console.error('Live Hotelbeds smoke test failed:', err.code || '', err.message);
  process.exit(1);
});
