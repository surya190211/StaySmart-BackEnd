import { store } from '../db/store.js';
import { AI_CONFIG } from './aiConfig.js';

/**
 * Loads DPDP-consented user preferences & interaction history for personalization.
 * Strictly returns null preferences if user is anonymous or has not granted consent.
 */
export async function getConsentedPersonalization(user) {
  if (!AI_CONFIG.features.enablePersonalization || !user || !user.id) {
    return { consented: false, reason: 'anonymous_session', profileSummary: null };
  }

  if (!user.dpdpConsentAt) {
    return { consented: false, reason: 'dpdp_consent_missing', profileSummary: null };
  }

  const [history, savedHotels] = await Promise.all([
    store.getSearchHistory(user.id, 5).catch(() => []),
    store.getSavedHotels(user.id).catch(() => []),
  ]);

  const preferredStays = user.profile?.travelPreferences?.preferredStays || 'both';
  const defaultStayType =
    preferredStays === 'hostels' ? 'Hostels' : preferredStays === 'hotels' ? 'Hotels' : 'All Stays';

  return {
    consented: true,
    reason: 'dpdp_consented',
    profileSummary: {
      preferredCurrency: user.profile?.preferredCurrency || 'INR',
      preferredDestinations: user.profile?.preferredDestinations || [],
      defaultStayType,
      budgetMaxInr: Number(user.profile?.budgetPreferences?.maxPriceInr) || null,
      recentDestinations: history.map((h) => h.destination).filter(Boolean),
      savedHotelIds: savedHotels.map((s) => s.hotelId),
    },
  };
}
