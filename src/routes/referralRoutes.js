import { Router } from 'express';
import { optionalAuth } from '../middleware/authMiddleware.js';
import { referralClickSchema, referralSchema } from '../utils/validation.js';
import { store } from '../db/store.js';
import { HOTEL_ADAPTERS, revalidateProviderOffer } from '../providers/hotels/hotelProviderFactory.js';
import { validateOutboundRedirectUrl } from '../utils/redirectPolicy.js';

const router = Router();

async function persistReferralSafely(payload) {
  try {
    return await store.createReferral(payload);
  } catch (err) {
    const persistenceErr = new Error('Unable to persist referral tracking record cleanly.');
    persistenceErr.statusCode = 503;
    persistenceErr.code = 'REFERRAL_PERSISTENCE_FAILED';
    persistenceErr.cause = err;
    throw persistenceErr;
  }
}

// POST /api/v1/referrals/click (and alias /api/referrals/click)
// Validates outbound URL, revalidates offer if provider supports it, logs click, and returns approved redirect URL.
router.post('/click', optionalAuth, async (req, res, next) => {
  try {
    const data = referralClickSchema.parse(req.body);
    const actorUserId = req.user?.id || null;

    if (
      data.isCached ||
      data.availabilityStatus === 'EXPIRED' ||
      data.availabilityStatus === 'UNAVAILABLE' ||
      data.availabilityStatus === 'UNVERIFIED_CACHED'
    ) {
      await persistReferralSafely({
        ...data,
        userId: actorUserId,
        originalPrice: data.displayedPrice,
        totalPriceInr: data.displayedPriceInr,
        outboundUrl: null,
        redirectStatus:
          data.availabilityStatus === 'EXPIRED' ? 'EXPIRED_BEFORE_REDIRECT' : 'OFFER_UNAVAILABLE',
        status: 'Blocked (Offer Expired or Unavailable)',
      }).catch(() => {});

      return res.status(409).json({
        error: 'This offer has expired or is no longer available for redirection.',
        code: data.availabilityStatus === 'EXPIRED' ? 'OFFER_EXPIRED' : 'OFFER_NOT_BOOKABLE',
        redirectApproved: false,
      });
    }

    // Validate outbound URL & approved domain allowlist BEFORE redirecting
    const initialUrlCheck = validateOutboundRedirectUrl(data.outboundUrl, data.providerId);
    if (!initialUrlCheck.valid) {
      const statusTag =
        initialUrlCheck.code === 'UNAPPROVED_REDIRECT_DOMAIN' ||
        initialUrlCheck.code === 'INSECURE_REDIRECT_URL' ||
        initialUrlCheck.code === 'API_ENDPOINT_NOT_REDIRECTABLE'
          ? 'BLOCKED_UNAPPROVED_DOMAIN'
          : 'REDIRECT_UNAVAILABLE';

      await persistReferralSafely({
        ...data,
        userId: actorUserId,
        originalPrice: data.displayedPrice,
        totalPriceInr: data.displayedPriceInr,
        outboundUrl: null,
        redirectStatus: statusTag,
        status: initialUrlCheck.reason,
      }).catch(() => {});

      const httpCode = statusTag === 'BLOCKED_UNAPPROVED_DOMAIN' ? 403 : 422;
      return res.status(httpCode).json({
        error:
          initialUrlCheck.code === 'MISSING_OUTBOUND_URL'
            ? 'External booking link currently unavailable.'
            : initialUrlCheck.reason,
        code: initialUrlCheck.code,
        redirectApproved: false,
        redirectStatus: statusTag,
      });
    }

    // Deduplicate rapid repeated clicks on identical search session + offer (unless confirming a detected price change)
    if (!data.confirmPriceChange) {
      const duplicate = await store.findRecentDuplicateClick({
        userId: actorUserId,
        anonymousSessionId: data.anonymousSessionId || null,
        searchSessionId: data.searchSessionId || null,
        hotelId: data.hotelId,
        providerId: data.providerId,
        offerId: data.offerId || null,
      });
      if (duplicate && duplicate.redirectStatus === 'REDIRECTED' && duplicate.outboundUrl) {
        return res.status(200).json({
          redirectApproved: true,
          duplicateClick: true,
          redirectStatus: 'REDIRECTED',
          redirectUrl: duplicate.outboundUrl,
          referral: duplicate,
          message: 'Existing validated redirect returned without double-counting click.',
        });
      }
    }

    // Revalidate offer against provider when adapter supports revalidateOffer & offerId is supplied
    let revalidatedOffer = null;
    let priceChanged = false;
    let materiallyChanged = false;
    let finalOutboundUrl = initialUrlCheck.url;

    const adapter = HOTEL_ADAPTERS[data.providerId];
    if (
      data.offerId &&
      adapter &&
      adapter.isConfigured() &&
      typeof adapter.revalidateOffer === 'function'
    ) {
      try {
        revalidatedOffer = await revalidateProviderOffer(data.providerId, data.offerId, {
          previousTotalInr: data.displayedPriceInr,
          previousTotalPrice: data.displayedPrice,
        });

        if (
          revalidatedOffer.availabilityStatus === 'EXPIRED' ||
          revalidatedOffer.availabilityStatus === 'UNAVAILABLE'
        ) {
          await persistReferralSafely({
            ...data,
            userId: actorUserId,
            originalPrice: data.displayedPrice,
            totalPriceInr: data.displayedPriceInr,
            outboundUrl: null,
            redirectStatus: 'EXPIRED_BEFORE_REDIRECT',
            status: 'Offer Expired During Revalidation',
          }).catch(() => {});

          return res.status(410).json({
            error: 'Offer expired or became unavailable during pre-redirect verification.',
            code: 'OFFER_EXPIRED',
            redirectApproved: false,
            redirectStatus: 'EXPIRED_BEFORE_REDIRECT',
          });
        }

        priceChanged = Boolean(revalidatedOffer.priceChanged);
        const roomChanged =
          data.roomType &&
          revalidatedOffer.roomType &&
          revalidatedOffer.roomType.toLowerCase() !== data.roomType.toLowerCase();
        const boardChanged =
          data.boardType &&
          revalidatedOffer.boardType &&
          revalidatedOffer.boardType.toLowerCase() !== data.boardType.toLowerCase();
        const policyChanged =
          data.cancellationPolicy &&
          revalidatedOffer.cancellationPolicy &&
          revalidatedOffer.cancellationPolicy.toLowerCase() !== data.cancellationPolicy.toLowerCase();
        materiallyChanged = Boolean(roomChanged || boardChanged || policyChanged);

        // If revalidation supplied an updated URL, re-verify its domain!
        if (revalidatedOffer.outboundUrl) {
          const freshUrlCheck = validateOutboundRedirectUrl(revalidatedOffer.outboundUrl, data.providerId);
          if (!freshUrlCheck.valid) {
            return res.status(403).json({
              error: freshUrlCheck.reason,
              code: freshUrlCheck.code,
              redirectApproved: false,
              redirectStatus: 'BLOCKED_UNAPPROVED_DOMAIN',
            });
          }
          finalOutboundUrl = freshUrlCheck.url;
        }

        if ((priceChanged || materiallyChanged) && !data.confirmPriceChange) {
          return res.status(200).json({
            redirectApproved: false,
            requiresUserConfirmation: true,
            redirectStatus: priceChanged ? 'PRICE_CHANGED' : 'TERMS_CHANGED',
            priceChanged,
            materiallyChanged,
            previousTotalPrice: data.displayedPrice ?? null,
            previousTotalInr: data.displayedPriceInr ?? null,
            revalidatedOffer,
            redirectUrl: finalOutboundUrl,
            message: 'Offer price or conditions changed after verification. Please review updated terms before continuing.',
          });
        }
      } catch (err) {
        if (err.code === 'OFFER_EXPIRED' || err.statusCode === 410) {
          return res.status(410).json({
            error: err.message || 'Offer expired during revalidation.',
            code: 'OFFER_EXPIRED',
            redirectApproved: false,
            redirectStatus: 'EXPIRED_BEFORE_REDIRECT',
          });
        }
        return res.status(err.statusCode || 503).json({
          error: err.message || 'Provider verification timed out; please retry before booking.',
          code: err.code || 'PROVIDER_UNAVAILABLE',
          redirectApproved: false,
          redirectStatus: 'REVALIDATION_FAILED',
        });
      }
    }

    const referral = await persistReferralSafely({
      userId: actorUserId,
      anonymousSessionId: data.anonymousSessionId || null,
      searchSessionId: data.searchSessionId || null,
      hotelId: data.hotelId,
      providerId: data.providerId,
      providerHotelId: data.providerHotelId,
      offerId: data.offerId || null,
      bookingProvider: data.bookingProvider,
      roomType: revalidatedOffer?.roomType || data.roomType,
      originalPrice: revalidatedOffer?.totalPrice ?? data.displayedPrice ?? null,
      totalPriceInr: data.displayedPriceInr ?? null,
      updatedPriceInr: revalidatedOffer?.normalizedTotalInr ?? data.displayedPriceInr ?? null,
      priceChanged,
      currency: revalidatedOffer?.currency || data.currency,
      checkIn: data.checkIn,
      checkOut: data.checkOut,
      outboundUrl: finalOutboundUrl,
      redirectStatus: 'REDIRECTED',
      hotelName: data.hotelName,
      destination: data.destination,
      status: 'Outbound Referral Redirected',
    });

    return res.status(201).json({
      redirectApproved: true,
      redirectStatus: 'REDIRECTED',
      redirectUrl: finalOutboundUrl,
      revalidatedOffer,
      referral,
      message: 'Offer validated and outbound click recorded.',
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/v1/referrals/:id/status
router.get('/:id/status', optionalAuth, async (req, res, next) => {
  try {
    const rec = await store.findReferralById(req.params.id);
    if (!rec) {
      return res.status(404).json({
        error: 'Referral record not found.',
        code: 'NOT_FOUND',
      });
    }
    if (rec.userId && (!req.user || (req.user.id !== rec.userId && req.user.role !== 'admin'))) {
      return res.status(403).json({
        error: 'Unauthorized access to user referral record.',
        code: 'FORBIDDEN',
      });
    }
    return res.json({
      id: rec.id,
      hotelId: rec.hotelId,
      providerId: rec.providerId,
      redirectStatus: rec.redirectStatus,
      isConfirmedBooking: Boolean(rec.isConfirmedBooking),
      confirmedCommission: rec.confirmedCommission ?? null,
      createdAt: rec.createdAt,
    });
  } catch (err) {
    return next(err);
  }
});

// Backwards-compatible POST /api/v1/referrals
router.post('/', optionalAuth, async (req, res, next) => {
  try {
    const data = referralSchema.parse(req.body);

    if (
      data.isCached ||
      data.availabilityStatus === 'EXPIRED' ||
      data.availabilityStatus === 'UNAVAILABLE' ||
      data.availabilityStatus === 'UNVERIFIED_CACHED'
    ) {
      return res.status(409).json({
        error: 'Cached, expired, or unavailable offers cannot be referred for booking. Please revalidate live availability first.',
        code: 'OFFER_NOT_BOOKABLE',
      });
    }

    let verifiedOffer = null;
    if (data.offerId && !data.rateVerified && data.providerId === 'hotelbeds') {
      verifiedOffer = await revalidateProviderOffer(data.providerId, data.offerId, {
        previousTotalInr: data.totalPriceInr,
      });
      if (verifiedOffer.availabilityStatus === 'EXPIRED' || verifiedOffer.availabilityStatus === 'UNAVAILABLE') {
        return res.status(410).json({
          error: 'Offer expired or unavailable during pre-referral CheckRates.',
          code: 'OFFER_EXPIRED',
        });
      }
    }

    const urlCheck = validateOutboundRedirectUrl(data.outboundUrl, data.providerId);
    const referral = await persistReferralSafely({
      userId: req.user?.id || null,
      hotelId: data.hotelId,
      providerId: data.providerId,
      providerHotelId: data.providerHotelId,
      offerId: data.offerId || null,
      bookingProvider: data.bookingProvider,
      roomType: verifiedOffer?.roomType || data.roomType,
      totalPriceInr: verifiedOffer?.normalizedTotalInr ?? data.totalPriceInr,
      currency: verifiedOffer?.currency || data.currency,
      checkIn: data.checkIn,
      checkOut: data.checkOut,
      outboundUrl: urlCheck.valid ? urlCheck.url : null,
      redirectStatus: urlCheck.valid ? 'REDIRECTED' : 'REDIRECT_UNAVAILABLE',
      hotelName: data.hotelName,
      destination: data.destination,
    });

    return res.status(201).json({
      message: verifiedOffer ? 'Rate revalidated via CheckRates and referral logged.' : 'Outbound booking referral logged.',
      revalidatedOffer: verifiedOffer,
      referral,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
