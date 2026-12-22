import { z } from 'zod';
import {
  diffDaysISO,
  getDefaultTravelDates,
  getTodayIST,
  isValidCalendarDate,
} from './dates.js';

export const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters long.').max(128),
  phoneNumber: z
    .string()
    .trim()
    .regex(/^(\+91[\s-]?)?[6-9]\d{9}$/, 'Please enter a valid Indian mobile number (+91 XXXXXXXXXX).')
    .optional()
    .or(z.literal('')),
  dpdpConsent: z.boolean().optional().default(false),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
  password: z.string().min(1, 'Password is required.'),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Reset token is invalid.'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters long.').max(128),
});

function addDateRangeValidation(schema) {
  return schema.superRefine((val, ctx) => {
    if (!isValidCalendarDate(val.checkIn)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checkIn'],
        message: 'Check-in must be a valid calendar date (YYYY-MM-DD).',
      });
      return;
    }
    if (!isValidCalendarDate(val.checkOut)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checkOut'],
        message: 'Check-out must be a valid calendar date (YYYY-MM-DD).',
      });
      return;
    }
    const today = getTodayIST();
    if (val.checkIn < today) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checkIn'],
        message: `Check-in date (${val.checkIn}) cannot be in the past.`,
      });
    }
    const nights = diffDaysISO(val.checkIn, val.checkOut);
    if (nights < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checkOut'],
        message: 'Check-out date must be at least 1 day after check-in date.',
      });
    } else if (nights > 30) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['checkOut'],
        message: 'Stay duration cannot exceed 30 nights per search.',
      });
    }
  });
}

export const hotelSearchSchema = addDateRangeValidation(
  z.object({
    destination: z.string().trim().min(1, 'Destination city or region is required.').max(150),
    checkIn: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Check-in date must be YYYY-MM-DD.'),
    checkOut: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Check-out date must be YYYY-MM-DD.'),
    guests: z.coerce.number().int().min(1).max(16).optional().default(2),
    adults: z.coerce.number().int().min(1).max(16).optional(),
    children: z.coerce.number().int().min(0).max(8).optional().default(0),
    childrenAges: z.array(z.coerce.number().int().min(0).max(17)).optional().default([]),
    rooms: z.coerce.number().int().min(1).max(8).optional().default(1),
    stayType: z.string().trim().optional().default('All Stays'),
    budgets: z.array(z.enum(['low', 'mid', 'high'])).optional(),
    minBudget: z.coerce.number().min(0).optional(),
    maxBudget: z.coerce.number().min(0).optional(),
    propertyTypes: z.array(z.enum(['hotel', 'hostel', 'resort', 'apartment', 'guesthouse', 'other'])).optional(),
    roomCategory: z.enum(['all', 'private_room', 'shared_dorm', 'female_dorm', 'male_dorm']).optional().default('all'),
    roomTypeQuery: z.string().trim().max(120).optional().default(''),
    cancellationPolicy: z.enum(['all', 'free_cancellation', 'non_refundable']).optional().default('all'),
    mealPlan: z.enum(['all', 'RO', 'BB', 'HB', 'FB', 'AI']).optional().default('all'),
    maxDistanceKm: z.coerce.number().min(0.5).max(100).optional(),
    minRating: z.coerce.number().min(0).max(10).optional().default(0),
    minStarRating: z.coerce.number().min(0).max(5).optional().default(0),
    minGuestRating: z.coerce.number().min(0).max(10).optional().default(0),
    amenities: z.array(z.string()).optional().default([]),
    sortBy: z
      .enum([
        'popularity',
        'recommended',
        'price_asc',
        'price_desc',
        'rating_desc',
        'star_rating_desc',
        'guest_rating_desc',
        'best_value',
        'distance_asc',
      ])
      .optional()
      .default('recommended'),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
    refresh: z.boolean().optional().default(false),
    searchSessionId: z.string().trim().max(120).optional(),
  })
);

export const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phoneNumber: z
    .string()
    .trim()
    .regex(/^(\+91[\s-]?)?[6-9]\d{9}$/, 'Please enter a valid Indian mobile number (+91 XXXXXXXXXX).')
    .optional()
    .nullable()
    .or(z.literal('')),
  preferredCurrency: z.enum(['INR', 'USD', 'EUR']).optional(),
  preferredDestinations: z.array(z.string()).optional(),
  travelPreferences: z
    .object({
      preferredStays: z.enum(['both', 'hotels', 'hostels']).optional(),
      aiRadius: z.union([z.literal(300), z.literal(500), z.literal('300'), z.literal('500')]).optional(),
      priceDropAlert: z.boolean().optional(),
    })
    .optional(),
  budgetPreferences: z
    .object({
      minPriceInr: z.coerce.number().min(0).optional(),
      maxPriceInr: z.coerce.number().min(0).optional(),
    })
    .optional(),
  dpdpConsent: z.boolean().optional(),
});

export const savedHotelSchema = z.object({
  hotelId: z.string().trim().min(1, 'hotelId is required.'),
  providerId: z.string().trim().optional(),
  providerHotelId: z.string().trim().optional(),
  hotelSnapshot: z.record(z.any()).optional(),
});

export const referralSchema = z.object({
  hotelId: z.string().trim().min(1),
  providerId: z.string().trim().min(1),
  providerHotelId: z.string().trim().min(1),
  bookingProvider: z.string().trim().min(1),
  offerId: z.string().trim().optional().nullable(),
  rateVerified: z.boolean().optional(),
  isCached: z.boolean().optional(),
  availabilityStatus: z.string().trim().optional(),
  roomType: z.string().trim().optional().default('Standard Room'),
  totalPriceInr: z.coerce.number().int().min(0).optional().nullable(),
  currency: z.string().trim().optional().default('INR'),
  checkIn: z.string().trim().optional(),
  checkOut: z.string().trim().optional(),
  outboundUrl: z.string().trim().min(1),
  hotelName: z.string().trim().optional(),
  destination: z.string().trim().optional(),
});

export const aiSearchSchema = z.object({
  query: z.string().trim().min(3, 'Please enter a natural language travel query.').max(500),
  checkIn: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkIn),
  checkOut: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkOut),
});

export const aiRecommendationSchema = z.object({
  prompt: z.string().trim().max(600).optional().default(''),
  destination: z.string().trim().max(150).optional().default(''),
  checkIn: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkIn),
  checkOut: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkOut),
  guests: z.coerce.number().int().min(1).max(16).optional().default(2),
  rooms: z.coerce.number().int().min(1).max(8).optional().default(1),
  maxBudgetInr: z.coerce.number().min(500).max(500000).optional(),
  amenities: z.array(z.string()).optional().default([]),
});

export const aiAssistantSchema = z.object({
  message: z.string().trim().min(2, 'Message is required.').max(1000),
  conversationId: z.string().trim().max(120).optional(),
  destination: z.string().trim().max(150).optional().default(''),
  hotelId: z.string().trim().max(150).optional().default(''),
  checkIn: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkIn),
  checkOut: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || getDefaultTravelDates().checkOut),
});

export const aiChatSchema = z.object({
  message: z.string().trim().min(2, 'Message is required.').max(1000),
  conversationId: z.string().trim().max(120).optional(),
  destination: z.string().trim().max(150).optional(),
  hotelId: z.string().trim().max(150).optional(),
  checkIn: z.string().trim().optional(),
  checkOut: z.string().trim().optional(),
});

export const referralClickSchema = z.object({
  searchSessionId: z.string().trim().max(120).optional().nullable(),
  anonymousSessionId: z.string().trim().max(120).optional().nullable(),
  hotelId: z.string().trim().min(1),
  providerId: z.string().trim().min(1),
  providerHotelId: z.string().trim().min(1),
  offerId: z.string().trim().optional().nullable(),
  bookingProvider: z.string().trim().min(1),
  roomType: z.string().trim().optional().default('Standard Room'),
  boardType: z.string().trim().optional(),
  cancellationPolicy: z.string().trim().optional(),
  displayedPrice: z.coerce.number().min(0).optional().nullable(),
  displayedPriceInr: z.coerce.number().int().min(0).optional().nullable(),
  currency: z.string().trim().optional().default('INR'),
  checkIn: z.string().trim().optional(),
  checkOut: z.string().trim().optional(),
  outboundUrl: z.string().trim().optional().nullable(),
  availabilityStatus: z.string().trim().optional(),
  rateVerified: z.boolean().optional(),
  isCached: z.boolean().optional(),
  confirmPriceChange: z.boolean().optional().default(false),
  hotelName: z.string().trim().optional(),
  destination: z.string().trim().optional(),
});

export const analyticsEventSchema = z.object({
  eventType: z.enum(['offer_view']),
  searchSessionId: z.string().trim().max(120).optional().nullable(),
  anonymousSessionId: z.string().trim().max(120).optional().nullable(),
  hotelId: z.string().trim().max(160).optional().nullable(),
  providerId: z.string().trim().max(80).optional().nullable(),
  offerId: z.string().trim().max(300).optional().nullable(),
  metadata: z.record(z.any()).optional().default({}),
});

export const aiNearbySchema = z.object({
  hotelId: z.string().trim().optional().default(''),
  destination: z.string().trim().optional().default(''),
  radius: z.coerce.number().int().min(100).max(5000).optional().default(300),
  category: z.enum(['all', 'stays', 'attractions', 'restaurants', 'shopping', 'entertainment', 'travel_tips']).optional().default('all'),
});

export const hotelDetailQuerySchema = addDateRangeValidation(
  z.object({
    checkIn: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || getDefaultTravelDates().checkIn)
      .pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Check-in date must be YYYY-MM-DD.')),
    checkOut: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || getDefaultTravelDates().checkOut)
      .pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Check-out date must be YYYY-MM-DD.')),
    guests: z.coerce.number().int().min(1).max(16).optional().default(2),
    adults: z.coerce.number().int().min(1).max(16).optional(),
    children: z.coerce.number().int().min(0).max(8).optional().default(0),
    rooms: z.coerce.number().int().min(1).max(8).optional().default(1),
  })
);

export const revalidateOfferSchema = z.object({
  providerId: z.string().trim().min(1, 'providerId is required to revalidate an offer.').max(60),
  offerId: z.string().trim().min(1, 'offerId is required to revalidate an offer.').max(300),
  previousTotalInr: z.coerce.number().min(0).optional().nullable(),
  previousTotalPrice: z.coerce.number().min(0).optional().nullable(),
});
