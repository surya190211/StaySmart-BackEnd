import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { savedHotelSchema, updateProfileSchema } from '../utils/validation.js';
import { sanitizeUser, store } from '../db/store.js';
import { getCachedVerifiedHotel } from '../providers/hotels/hotelProviderFactory.js';

const router = Router();
router.use(requireAuth);

router.get('/profile', async (req, res, next) => {
  try {
    const user = await store.findUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    return res.json({ user: sanitizeUser(user, user.profile) });
  } catch (err) {
    return next(err);
  }
});

router.put('/profile', async (req, res, next) => {
  try {
    const updates = updateProfileSchema.parse(req.body);
    const updated = await store.updateUserAndProfile(req.user.id, updates);
    if (!updated) return res.status(404).json({ error: 'User not found.' });
    return res.json({
      message: 'Profile and preferences updated.',
      user: sanitizeUser(updated, updated.profile),
    });
  } catch (err) {
    return next(err);
  }
});

// DPDP Act right to erasure / account deletion
router.delete('/profile', async (req, res, next) => {
  try {
    await store.deleteUser(req.user.id);
    return res.json({
      message: 'Your StaySmart account and personal data have been deleted.',
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/saved-hotels', async (req, res, next) => {
  try {
    const savedHotels = await store.getSavedHotels(req.user.id);
    return res.json({ savedHotels });
  } catch (err) {
    return next(err);
  }
});

router.post('/saved-hotels', async (req, res, next) => {
  try {
    const { hotelId, providerId, providerHotelId, hotelSnapshot } = savedHotelSchema.parse(req.body);
    const verified = getCachedVerifiedHotel(hotelId) || hotelSnapshot;

    if (!verified || !verified.providerId || !verified.providerHotelId) {
      return res.status(400).json({
        error: 'Only verified hotel records with valid provider identifiers can be saved.',
        code: 'UNVERIFIED_HOTEL',
      });
    }

    const record = await store.saveHotel(req.user.id, {
      hotelId,
      providerId: providerId || verified.providerId,
      providerHotelId: providerHotelId || verified.providerHotelId,
      hotelSnapshot: verified,
    });

    return res.status(201).json({
      message: 'Verified hotel saved to your wishlist.',
      savedHotel: record,
    });
  } catch (err) {
    return next(err);
  }
});

router.delete('/saved-hotels/:id', async (req, res, next) => {
  try {
    await store.removeSavedHotel(req.user.id, req.params.id);
    return res.json({ message: 'Hotel removed from your wishlist.' });
  } catch (err) {
    return next(err);
  }
});

router.get('/search-history', async (req, res, next) => {
  try {
    const history = await store.getSearchHistory(req.user.id, 15);
    return res.json({ history });
  } catch (err) {
    return next(err);
  }
});

router.get('/referrals', async (req, res, next) => {
  try {
    const referrals = await store.getUserReferrals(req.user.id);
    return res.json({ referrals });
  } catch (err) {
    return next(err);
  }
});

router.delete('/referrals/:id', async (req, res, next) => {
  try {
    await store.deleteReferral(req.user.id, req.params.id);
    return res.json({ message: 'Referral record removed.' });
  } catch (err) {
    return next(err);
  }
});

export default router;
