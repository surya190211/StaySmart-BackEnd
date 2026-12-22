import { normalizeToINR } from '../utils/currency.js';
import { validateOutboundRedirectUrl } from '../utils/redirectPolicy.js';

const CANONICAL_OFFER_STATUSES = new Set([
  'AVAILABLE',
  'RECHECK_REQUIRED',
  'PRICE_CHANGED',
  'UNAVAILABLE',
  'EXPIRED',
  'UNVERIFIED_CACHED',
]);

export function buildInternalHotelId(providerId, providerHotelId) {
  return `${String(providerId).toLowerCase()}__${String(providerHotelId).trim()}`;
}

export function normalizeHotelRecord(raw) {
  if (!raw || !raw.providerId || !raw.providerHotelId || !raw.hotelName) {
    throw new Error('Verified hotel record requires providerId, providerHotelId, and hotelName.');
  }

  const propertyType = String(raw.propertyType || 'hotel').toLowerCase();
  const PROPERTY_TYPE_LABELS = {
    hotel: 'Hotel',
    hostel: 'Hostel',
    resort: 'Resort',
    apartment: 'Apartment',
    guesthouse: 'Guesthouse',
    other: 'Accommodation',
  };
  const canonicalType = PROPERTY_TYPE_LABELS[propertyType] ? propertyType : 'other';

  const internalHotelId =
    raw.internalHotelId || buildInternalHotelId(raw.providerId, raw.providerHotelId);

  const normalizedImages = Array.isArray(raw.images)
    ? raw.images
        .filter((img) => img && typeof img.url === 'string' && img.url.startsWith('http'))
        .map((img) => ({
          url: img.url,
          sizes: img.sizes && typeof img.sizes === 'object' ? img.sizes : { large: img.url },
          caption: img.caption || raw.hotelName,
          attribution: img.attribution || raw.providerName || raw.providerId,
          providerId: raw.providerId,
        }))
    : [];

  // FIX 3: Strict separation of official starRating vs guest review rating (never mix!)
  const starRating =
    typeof raw.starRating === 'number' && Number.isFinite(raw.starRating)
      ? raw.starRating
      : typeof raw.rating === 'number' && Number.isFinite(raw.rating) && /star|category|hotel/i.test(raw.ratingSource || '')
        ? raw.rating
        : null;
  const starRatingSource = raw.starRatingSource || (starRating !== null ? raw.ratingSource || 'Provider Category' : null);

  const guestRating =
    typeof raw.guestRating === 'number' && Number.isFinite(raw.guestRating)
      ? raw.guestRating
      : typeof raw.rating === 'number' && Number.isFinite(raw.rating) && starRating === null && /guest|review/i.test(raw.ratingSource || '')
        ? raw.rating
        : null;
  const guestRatingScale =
    guestRating !== null
      ? Number(raw.guestRatingScale) || (guestRating > 5 ? 10 : 5)
      : null;
  const guestRatingSource =
    raw.guestRatingSource || (guestRating !== null ? raw.ratingSource || 'Verified Guest Reviews' : null);
  const reviewCount =
    typeof raw.reviewCount === 'number' && Number.isFinite(raw.reviewCount) && raw.reviewCount >= 0
      ? raw.reviewCount
      : null;

  const primaryRating = guestRating ?? starRating ?? null;
  const primaryRatingSource =
    (guestRating !== null ? guestRatingSource : starRatingSource) || raw.ratingSource || null;

  return {
    internalHotelId,
    providerId: raw.providerId,
    providerHotelId: String(raw.providerHotelId),
    hotelName: String(raw.hotelName).trim(),
    propertyType: canonicalType,
    propertyTypeLabel: raw.propertyTypeLabel || PROPERTY_TYPE_LABELS[canonicalType],
    accommodationTypeCode: raw.accommodationTypeCode || null,
    address: raw.address ? String(raw.address).trim() : '',
    city: raw.city ? String(raw.city).trim() : '',
    state: raw.state ? String(raw.state).trim() : null,
    country: raw.country ? String(raw.country).trim() : '',
    latitude: typeof raw.latitude === 'number' && Number.isFinite(raw.latitude) ? raw.latitude : null,
    longitude: typeof raw.longitude === 'number' && Number.isFinite(raw.longitude) ? raw.longitude : null,
    distanceFromCenterMetres: raw.distanceFromCenterMetres ?? null,
    distanceFromCenterKm: raw.distanceFromCenterKm ?? null,
    description: raw.description ? String(raw.description).trim() : null,
    amenities: Array.isArray(raw.amenities) ? raw.amenities.map((a) => String(a)) : [],
    images: normalizedImages,
    rating: primaryRating,
    ratingSource: primaryRatingSource,
    starRating,
    starRatingSource,
    guestRating,
    guestRatingScale,
    guestRatingSource,
    reviewCount,
    sources: raw.sources || [
      {
        providerId: raw.providerId,
        providerName: raw.providerName || raw.providerId,
        providerHotelId: String(raw.providerHotelId),
      },
    ],
    offers: Array.isArray(raw.offers) ? raw.offers : [],
  };
}

export function normalizeOfferRecord(raw) {
  if (!raw || !raw.providerId || !raw.providerHotelId || !raw.checkIn || !raw.checkOut) {
    throw new Error('Verified offer record requires providerId, providerHotelId, checkIn, and checkOut.');
  }

  const baseNum = Number(raw.basePrice);
  const taxesNum = Number(raw.taxes ?? 0);
  const serviceNum = raw.serviceCharges !== undefined && raw.serviceCharges !== null ? Number(raw.serviceCharges) : null;
  const otherFeesNum = raw.otherFees !== undefined && raw.otherFees !== null ? Number(raw.otherFees) : null;
  const totalNum = raw.totalPrice !== undefined && raw.totalPrice !== null
    ? Number(raw.totalPrice)
    : Number.isFinite(baseNum)
      ? baseNum + (Number.isFinite(taxesNum) ? taxesNum : 0) + (serviceNum || 0) + (otherFeesNum || 0)
      : NaN;

  const basePrice = Number.isFinite(baseNum) ? baseNum : 0;
  const taxes = Number.isFinite(taxesNum) ? taxesNum : 0;
  const serviceCharges = serviceNum !== null && Number.isFinite(serviceNum) ? serviceNum : null;
  const otherFees = otherFeesNum !== null && Number.isFinite(otherFeesNum) ? otherFeesNum : null;
  const totalPrice = Number.isFinite(totalNum) ? totalNum : basePrice + taxes;

  const originalCurrency = String(raw.currency || 'INR').toUpperCase();

  const fxBase = normalizeToINR(basePrice, originalCurrency);
  const fxTaxes = normalizeToINR(taxes, originalCurrency);
  const fxTotal = normalizeToINR(totalPrice, originalCurrency);
  const fxService = serviceCharges !== null ? normalizeToINR(serviceCharges, originalCurrency) : null;
  const fxOther = otherFees !== null ? normalizeToINR(otherFees, originalCurrency) : null;

  const policyText = String(raw.cancellationPolicy || 'See provider terms at booking');
  const isFreeCancellation =
    typeof raw.isFreeCancellation === 'boolean'
      ? raw.isFreeCancellation
      : /free|refundable/i.test(policyText) && !/non[\s\-]?refundable/i.test(policyText);

  const rawStatus = String(raw.availabilityStatus || 'AVAILABLE').toUpperCase();
  const availabilityStatus = CANONICAL_OFFER_STATUSES.has(rawStatus) ? rawStatus : 'UNAVAILABLE';

  const urlCheck = validateOutboundRedirectUrl(raw.outboundUrl, raw.providerId);
  const isBookedStatusBlocked =
    availabilityStatus === 'UNAVAILABLE' ||
    availabilityStatus === 'EXPIRED' ||
    availabilityStatus === 'UNVERIFIED_CACHED';
  const redirectEligible = Boolean(urlCheck.valid && !isBookedStatusBlocked && !raw.isCached);
  const redirectUnavailableReason = !urlCheck.valid
    ? raw.redirectUnavailableReason || urlCheck.reason
    : isBookedStatusBlocked || raw.isCached
      ? 'Offer is expired, unavailable, or cached and cannot be redirected without live revalidation.'
      : null;

  const roomCategory = raw.roomCategory || 'private_room';
  const occupancyBasis = raw.occupancyBasis || 'per_room';
  const genderRestriction =
    raw.genderRestriction ||
    (roomCategory === 'female_dorm'
      ? 'female_only'
      : roomCategory === 'male_dorm'
        ? 'male_only'
        : roomCategory === 'shared_dorm'
          ? 'mixed'
          : null);
  const availableBeds =
    typeof raw.availableBeds === 'number' && Number.isFinite(raw.availableBeds) ? raw.availableBeds : null;
  const maxCapacity =
    typeof raw.maxCapacity === 'number' && Number.isFinite(raw.maxCapacity) ? raw.maxCapacity : null;
  const bathroomType =
    raw.bathroomType === 'shared' || raw.bathroomType === 'private' ? raw.bathroomType : null;
  const normalizedTotalInrVal = fxTotal.fxVerified ? fxTotal.normalizedInr : null;

  return {
    providerId: raw.providerId,
    providerName: raw.providerName || raw.providerId,
    providerHotelId: String(raw.providerHotelId),
    offerId: raw.offerId ? String(raw.offerId) : null,
    roomType: raw.roomType ? String(raw.roomType).trim() : 'Standard Room',
    roomCategory,
    occupancyBasis,
    genderRestriction,
    availableBeds,
    maxCapacity,
    bathroomType,
    pricePerBedInr: occupancyBasis === 'per_bed' ? normalizedTotalInrVal : null,
    pricePerRoomInr: occupancyBasis === 'per_room' ? normalizedTotalInrVal : null,
    boardCode: raw.boardCode ? String(raw.boardCode).toUpperCase() : 'RO',
    boardType: raw.boardType ? String(raw.boardType).trim() : 'Room Only',
    rateType: raw.rateType ? String(raw.rateType).toUpperCase() : 'BOOKABLE',
    rateVerified: Boolean(raw.rateVerified),
    checkIn: String(raw.checkIn),
    checkOut: String(raw.checkOut),
    guestCount: Number(raw.guestCount) || 2,
    adults: Number(raw.adults ?? raw.guestCount) || 2,
    children: Number(raw.children) || 0,
    roomCount: Number(raw.roomCount) || 1,
    basePrice,
    taxes,
    serviceCharges,
    otherFees,
    totalPrice,
    currency: originalCurrency,
    normalizedCurrency: fxTotal.fxVerified ? 'INR' : originalCurrency,
    normalizedBaseInr: fxBase.fxVerified ? fxBase.normalizedInr : null,
    normalizedTaxesInr: fxTaxes.fxVerified ? fxTaxes.normalizedInr : null,
    normalizedServiceChargesInr: fxService?.fxVerified ? fxService.normalizedInr : null,
    normalizedOtherFeesInr: fxOther?.fxVerified ? fxOther.normalizedInr : null,
    normalizedTotalInr: fxTotal.fxVerified ? fxTotal.normalizedInr : null,
    fxVerified: Boolean(fxTotal.fxVerified),
    fxTimestamp: fxTotal.fxTimestamp || null,
    fxSource: fxTotal.fxSource || null,
    isConverted: fxTotal.isConverted,
    conversionNote: fxTotal.conversionNote,
    cancellationPolicy: policyText,
    isFreeCancellation,
    availabilityStatus,
    previousTotalInr: raw.previousTotalInr ?? null,
    previousTotalPrice: raw.previousTotalPrice ?? null,
    priceDifferenceInr: raw.priceDifferenceInr ?? null,
    offerTimestamp: raw.offerTimestamp || new Date().toISOString(),
    apiRevalidationUrl: raw.apiRevalidationUrl || null,
    outboundUrl: redirectEligible ? urlCheck.url : null,
    redirectEligible,
    redirectStatusLabel: redirectEligible
      ? 'Eligible for provider redirect'
      : 'External booking link currently unavailable',
    redirectUnavailableReason,
    isCached: Boolean(raw.isCached),
  };
}
