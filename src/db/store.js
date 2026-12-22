import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { getDatabaseStatus, getPrismaClient } from './prisma.js';
import { getDefaultTravelDates } from '../utils/dates.js';

// In-memory store used ONLY for user/session/history/saved-snapshot persistence when PostgreSQL is unavailable in dev/test.
// Strictly contains ZERO fictional hotels, ZERO fictional prices, and ZERO fabricated places.
const fallbackUsers = new Map();
const fallbackProfiles = new Map();
const fallbackResetTokens = new Map();
const fallbackSavedHotels = new Map(); // userId -> Map(hotelId -> { hotelId, providerId, providerHotelId, hotelSnapshot, savedAt })
const fallbackSearchHistory = [];
const fallbackReferrals = [];
const fallbackAiRecommendations = [];
const fallbackAnalyticsEvents = [];
const fallbackConversations = new Map(); // id -> { id, userId, state, lastActivityAt, expiresAt, createdAt, updatedAt, messages: [] }
const revokedTokenJtis = new Map(); // jti -> expiresAtMs
const userRevokedBeforeSec = new Map(); // userId -> epochSeconds
const inFlightRefreshJtis = new Set();

function pruneExpiredRevocations() {
  const now = Date.now();
  for (const [jti, exp] of revokedTokenJtis.entries()) {
    if (exp && exp < now) revokedTokenJtis.delete(jti);
  }
}

let fallbackInitialized = false;

function ensureFallbackSeeded() {
  if (env.isProd || fallbackInitialized) return;
  fallbackInitialized = true;

  const demoPasswordHash = bcrypt.hashSync('staysmart123', 10);
  const elenaId = 'demo-elena-rostova';

  fallbackUsers.set(elenaId, {
    id: elenaId,
    fullName: 'Elena Rostova',
    email: 'elena.rostova@studio-mail.com',
    hashedPassword: demoPasswordHash,
    phoneNumber: '+91 98201 44510',
    role: 'user',
    dpdpConsentAt: new Date('2025-06-15T10:00:00Z'),
    createdAt: new Date('2025-06-15T10:00:00Z'),
    updatedAt: new Date('2025-06-15T10:00:00Z'),
  });

  fallbackProfiles.set(elenaId, {
    id: 'prof-elena',
    userId: elenaId,
    preferredCurrency: 'INR',
    preferredDestinations: ['Jaipur', 'Udaipur', 'Goa'],
    travelPreferences: {
      preferredStays: 'both',
      aiRadius: '300',
      priceDropAlert: true,
    },
    budgetPreferences: {
      minPriceInr: 3000,
      maxPriceInr: 20000,
    },
    updatedAt: new Date(),
  });

  fallbackSavedHotels.set(elenaId, new Map());
}

function usePostgres() {
  return getDatabaseStatus().connected;
}

export function sanitizeUser(user, profile = null) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phoneNumber: user.phoneNumber || null,
    role: user.role || 'user',
    dpdpConsentAt: user.dpdpConsentAt || null,
    createdAt: user.createdAt,
    memberSince: new Date(user.createdAt).getFullYear().toString(),
    profile: profile
      ? {
          preferredCurrency: profile.preferredCurrency,
          preferredDestinations: profile.preferredDestinations || [],
          travelPreferences: profile.travelPreferences || {
            preferredStays: 'both',
            aiRadius: '300',
            priceDropAlert: true,
          },
          budgetPreferences: profile.budgetPreferences || {},
        }
      : {
          preferredCurrency: 'INR',
          preferredDestinations: [],
          travelPreferences: {
            preferredStays: 'both',
            aiRadius: '300',
            priceDropAlert: true,
          },
          budgetPreferences: {},
        },
  };
}

export const store = {
  // --- USERS & AUTH ---
  async findUserByEmail(email) {
    ensureFallbackSeeded();
    const clean = email.trim().toLowerCase();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.user.findUnique({ where: { email: clean }, include: { profile: true } });
    }
    for (const u of fallbackUsers.values()) {
      if (u.email === clean) {
        return { ...u, profile: fallbackProfiles.get(u.id) || null };
      }
    }
    return null;
  },

  async findUserById(id) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.user.findUnique({ where: { id }, include: { profile: true } });
    }
    const u = fallbackUsers.get(id);
    if (!u) return null;
    return { ...u, profile: fallbackProfiles.get(id) || null };
  },

  async createUser({ fullName, email, hashedPassword, phoneNumber = null, role = 'user', dpdpConsentAt = null }) {
    ensureFallbackSeeded();
    const cleanEmail = email.trim().toLowerCase();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.user.create({
        data: {
          fullName,
          email: cleanEmail,
          hashedPassword,
          phoneNumber: phoneNumber || null,
          role,
          dpdpConsentAt,
          profile: {
            create: {
              preferredCurrency: 'INR',
              preferredDestinations: ['Jaipur', 'Udaipur', 'Goa'],
              travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
              budgetPreferences: { minPriceInr: 2500, maxPriceInr: 20000 },
            },
          },
        },
        include: { profile: true },
      });
    }

    const id = `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date();
    const user = {
      id,
      fullName,
      email: cleanEmail,
      hashedPassword,
      phoneNumber: phoneNumber || null,
      role,
      dpdpConsentAt,
      createdAt: now,
      updatedAt: now,
    };
    const profile = {
      id: `prof-${id}`,
      userId: id,
      preferredCurrency: 'INR',
      preferredDestinations: ['Jaipur', 'Udaipur', 'Goa'],
      travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
      budgetPreferences: { minPriceInr: 2500, maxPriceInr: 20000 },
      updatedAt: now,
    };
    fallbackUsers.set(id, user);
    fallbackProfiles.set(id, profile);
    fallbackSavedHotels.set(id, new Map());
    return { ...user, profile };
  },

  async updateUserAndProfile(userId, updates) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const userUpdate = {};
      if (updates.fullName) userUpdate.fullName = updates.fullName;
      if (updates.phoneNumber !== undefined) userUpdate.phoneNumber = updates.phoneNumber || null;
      if (typeof updates.dpdpConsent === 'boolean') {
        userUpdate.dpdpConsentAt = updates.dpdpConsent ? new Date() : null;
      }

      if (Object.keys(userUpdate).length > 0) {
        await prisma.user.update({ where: { id: userId }, data: userUpdate });
      }

      const existingProfile = await prisma.userProfile.findUnique({ where: { userId } });
      const nextTravelPrefs = {
        ...(existingProfile?.travelPreferences || {}),
        ...(updates.travelPreferences || {}),
      };
      const nextBudgetPrefs = {
        ...(existingProfile?.budgetPreferences || {}),
        ...(updates.budgetPreferences || {}),
      };

      await prisma.userProfile.upsert({
        where: { userId },
        create: {
          userId,
          preferredCurrency: updates.preferredCurrency || 'INR',
          preferredDestinations: updates.preferredDestinations || [],
          travelPreferences: nextTravelPrefs,
          budgetPreferences: nextBudgetPrefs,
        },
        update: {
          ...(updates.preferredCurrency ? { preferredCurrency: updates.preferredCurrency } : {}),
          ...(updates.preferredDestinations ? { preferredDestinations: updates.preferredDestinations } : {}),
          ...(updates.travelPreferences ? { travelPreferences: nextTravelPrefs } : {}),
          ...(updates.budgetPreferences ? { budgetPreferences: nextBudgetPrefs } : {}),
        },
      });

      return prisma.user.findUnique({ where: { id: userId }, include: { profile: true } });
    }

    const user = fallbackUsers.get(userId);
    if (!user) return null;
    if (updates.fullName) user.fullName = updates.fullName;
    if (updates.phoneNumber !== undefined) user.phoneNumber = updates.phoneNumber || null;
    if (typeof updates.dpdpConsent === 'boolean') {
      user.dpdpConsentAt = updates.dpdpConsent ? user.dpdpConsentAt || new Date() : null;
    }
    user.updatedAt = new Date();

    const prof = fallbackProfiles.get(userId) || {
      id: `prof-${userId}`,
      userId,
      preferredCurrency: 'INR',
      preferredDestinations: [],
      travelPreferences: {},
      budgetPreferences: {},
    };
    if (updates.preferredCurrency) prof.preferredCurrency = updates.preferredCurrency;
    if (updates.preferredDestinations) prof.preferredDestinations = updates.preferredDestinations;
    if (updates.travelPreferences) {
      prof.travelPreferences = { ...prof.travelPreferences, ...updates.travelPreferences };
    }
    if (updates.budgetPreferences) {
      prof.budgetPreferences = { ...prof.budgetPreferences, ...updates.budgetPreferences };
    }
    prof.updatedAt = new Date();
    fallbackProfiles.set(userId, prof);
    return { ...user, profile: prof };
  },

  async deleteUser(userId) {
    ensureFallbackSeeded();
    await this.revokeAllUserTokensBefore(userId);
    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.user.delete({ where: { id: userId } });
      return true;
    }
    fallbackUsers.delete(userId);
    fallbackProfiles.delete(userId);
    fallbackSavedHotels.delete(userId);
    for (let i = fallbackSearchHistory.length - 1; i >= 0; i--) {
      if (fallbackSearchHistory[i].userId === userId) fallbackSearchHistory.splice(i, 1);
    }
    for (let i = fallbackReferrals.length - 1; i >= 0; i--) {
      if (fallbackReferrals[i].userId === userId) fallbackReferrals.splice(i, 1);
    }
    for (let i = fallbackAiRecommendations.length - 1; i >= 0; i--) {
      if (fallbackAiRecommendations[i].userId === userId) fallbackAiRecommendations.splice(i, 1);
    }
    for (const [cid, conv] of fallbackConversations.entries()) {
      if (conv.userId === userId) fallbackConversations.delete(cid);
    }
    return true;
  },

  async revokeToken(jti, expEpochSec = null, userId = null) {
    if (!jti) return;
    pruneExpiredRevocations();
    const expiresAtMs = expEpochSec ? expEpochSec * 1000 : Date.now() + 30 * 24 * 60 * 60 * 1000;
    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.revokedToken.upsert({
        where: { jti },
        create: { jti, userId, expiresAt: new Date(expiresAtMs) },
        update: { expiresAt: new Date(expiresAtMs) },
      });
    }
    revokedTokenJtis.set(jti, expiresAtMs);
  },

  async revokeAllUserTokensBefore(userId, atEpochSec = Math.floor(Date.now() / 1000)) {
    if (!userId) return;
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const cutoffJti = `user-cutoff:${userId}`;
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await prisma.revokedToken.upsert({
        where: { jti: cutoffJti },
        create: { jti: cutoffJti, userId, expiresAt, revokedAt: new Date(atEpochSec * 1000) },
        update: { expiresAt, revokedAt: new Date(atEpochSec * 1000) },
      });
    }
    userRevokedBeforeSec.set(userId, atEpochSec);
  },

  isTokenRevoked(jti, userId = null, issuedAtSec = null) {
    pruneExpiredRevocations();
    if (jti && revokedTokenJtis.has(jti)) return true;
    if (userId && userRevokedBeforeSec.has(userId)) {
      const cutoff = userRevokedBeforeSec.get(userId);
      if (!issuedAtSec || issuedAtSec <= cutoff) return true;
    }
    return false;
  },

  async isTokenRevokedAsync(jti, userId = null, issuedAtSec = null) {
    if (this.isTokenRevoked(jti, userId, issuedAtSec)) return true;
    if (usePostgres()) {
      const prisma = getPrismaClient();
      if (jti) {
        const hit = await prisma.revokedToken.findUnique({ where: { jti } });
        if (hit) {
          revokedTokenJtis.set(jti, hit.expiresAt.getTime());
          return true;
        }
      }
      if (userId) {
        const cutoffRow = await prisma.revokedToken.findUnique({
          where: { jti: `user-cutoff:${userId}` },
        });
        if (cutoffRow) {
          const cutoffSec = Math.floor(cutoffRow.revokedAt.getTime() / 1000);
          userRevokedBeforeSec.set(userId, cutoffSec);
          if (!issuedAtSec || issuedAtSec <= cutoffSec) return true;
        }
      }
    }
    return false;
  },

  async consumeRefreshTokenOnce({ jti, userId = null, issuedAtSec = null, expEpochSec = null }) {
    if (!jti) return false;
    if (this.isTokenRevoked(jti, userId, issuedAtSec)) return false;
    if (inFlightRefreshJtis.has(jti)) return false;

    const expiresAtMs = expEpochSec ? expEpochSec * 1000 : Date.now() + 30 * 24 * 60 * 60 * 1000;
    inFlightRefreshJtis.add(jti);
    try {
      if (usePostgres()) {
        const prisma = getPrismaClient();
        if (userId) {
          const cutoffRow = await prisma.revokedToken.findUnique({
            where: { jti: `user-cutoff:${userId}` },
          });
          if (cutoffRow) {
            const cutoffSec = Math.floor(cutoffRow.revokedAt.getTime() / 1000);
            userRevokedBeforeSec.set(userId, cutoffSec);
            if (!issuedAtSec || issuedAtSec <= cutoffSec) return false;
          }
        }
        try {
          await prisma.revokedToken.create({
            data: { jti, userId, expiresAt: new Date(expiresAtMs) },
          });
        } catch (err) {
          if (err?.code === 'P2002') {
            revokedTokenJtis.set(jti, expiresAtMs);
            return false;
          }
          throw err;
        }
      }
      revokedTokenJtis.set(jti, expiresAtMs);
      return true;
    } finally {
      inFlightRefreshJtis.delete(jti);
    }
  },

  async createPasswordResetToken({ userId, tokenHash, expiresAt }) {
    ensureFallbackSeeded();
    const now = new Date();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const [, created] = await prisma.$transaction([
        prisma.passwordResetToken.updateMany({
          where: { userId, usedAt: null },
          data: { usedAt: now },
        }),
        prisma.passwordResetToken.create({
          data: { userId, tokenHash, expiresAt },
        }),
      ]);
      return created;
    }
    for (const existing of fallbackResetTokens.values()) {
      if (existing.userId === userId && !existing.usedAt) {
        existing.usedAt = now;
      }
    }
    const entry = { id: `rst-${Date.now()}`, userId, tokenHash, expiresAt, usedAt: null, createdAt: now };
    fallbackResetTokens.set(tokenHash, entry);
    return entry;
  },

  async consumePasswordResetToken(tokenHash, newHashedPassword) {
    ensureFallbackSeeded();
    const now = new Date();
    const cutoffEpochSec = Math.floor(now.getTime() / 1000);
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
      if (!record || record.usedAt || record.expiresAt < now) {
        return null;
      }
      const cutoffJti = `user-cutoff:${record.userId}`;
      const revExpiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      await prisma.$transaction([
        prisma.user.update({ where: { id: record.userId }, data: { hashedPassword: newHashedPassword } }),
        prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: now } }),
        prisma.revokedToken.upsert({
          where: { jti: cutoffJti },
          create: {
            jti: cutoffJti,
            userId: record.userId,
            expiresAt: revExpiresAt,
            revokedAt: new Date(cutoffEpochSec * 1000),
          },
          update: {
            expiresAt: revExpiresAt,
            revokedAt: new Date(cutoffEpochSec * 1000),
          },
        }),
      ]);
      userRevokedBeforeSec.set(record.userId, cutoffEpochSec);
      return record.userId;
    }

    const record = fallbackResetTokens.get(tokenHash);
    if (!record || record.usedAt || record.expiresAt < now) return null;
    const user = fallbackUsers.get(record.userId);
    if (!user) return null;
    user.hashedPassword = newHashedPassword;
    user.updatedAt = now;
    record.usedAt = now;
    userRevokedBeforeSec.set(user.id, cutoffEpochSec);
    return user.id;
  },

  // --- VERIFIED HOTEL PERSISTENCE (PostgreSQL when connected) ---
  async upsertVerifiedHotel(hotel) {
    if (!usePostgres() || !hotel?.internalHotelId) return null;
    const prisma = getPrismaClient();
    return prisma.hotel.upsert({
      where: { id: hotel.internalHotelId },
      create: {
        id: hotel.internalHotelId,
        providerId: hotel.providerId,
        providerHotelId: hotel.providerHotelId,
        hotelName: hotel.hotelName,
        address: hotel.address || '',
        city: hotel.city || '',
        state: hotel.state || null,
        country: hotel.country || 'India',
        latitude: hotel.latitude ?? null,
        longitude: hotel.longitude ?? null,
        description: hotel.description || null,
        amenities: hotel.amenities || [],
        images: hotel.images || [],
        rating: hotel.rating ?? null,
        ratingSource: hotel.ratingSource || null,
        providerSources: hotel.sources || [],
      },
      update: {
        hotelName: hotel.hotelName,
        address: hotel.address || '',
        latitude: hotel.latitude ?? null,
        longitude: hotel.longitude ?? null,
        description: hotel.description || null,
        amenities: hotel.amenities || [],
        images: hotel.images || [],
        rating: hotel.rating ?? null,
        ratingSource: hotel.ratingSource || null,
        providerSources: hotel.sources || [],
      },
    });
  },

  // --- SAVED HOTELS ---
  async getSavedHotels(userId) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const saved = await prisma.savedHotel.findMany({
        where: { userId },
        include: { hotel: true },
        orderBy: { savedAt: 'desc' },
      });
      return saved.map((s) => ({
        id: s.id,
        hotelId: s.hotelId,
        providerId: s.providerId || s.hotel?.providerId,
        providerHotelId: s.providerHotelId || s.hotel?.providerHotelId,
        savedAt: s.savedAt,
        hotel: s.hotelSnapshot || s.hotel,
      }));
    }

    const map = fallbackSavedHotels.get(userId) || new Map();
    return Array.from(map.values()).sort((a, b) => new Date(b.savedAt) - new Date(a.savedAt));
  },

  async saveHotel(userId, { hotelId, providerId, providerHotelId, hotelSnapshot }) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      if (hotelSnapshot) {
        await this.upsertVerifiedHotel(hotelSnapshot);
      } else {
        await prisma.hotel.upsert({
          where: { id: hotelId },
          create: {
            id: hotelId,
            providerId: providerId || hotelId.split('__')[0] || 'unknown',
            providerHotelId: providerHotelId || hotelId.split('__')[1] || hotelId,
            hotelName: hotelId,
            address: '',
            city: '',
            country: 'India',
          },
          update: {},
        });
      }
      return prisma.savedHotel.upsert({
        where: { userId_hotelId: { userId, hotelId } },
        create: {
          userId,
          hotelId,
          providerId: providerId || null,
          providerHotelId: providerHotelId || null,
          hotelSnapshot: hotelSnapshot || null,
        },
        update: {
          hotelSnapshot: hotelSnapshot || undefined,
        },
      });
    }
    if (!fallbackSavedHotels.has(userId)) fallbackSavedHotels.set(userId, new Map());
    const entry = {
      id: `sav-${hotelId}`,
      userId,
      hotelId,
      providerId: providerId || null,
      providerHotelId: providerHotelId || null,
      hotel: hotelSnapshot || null,
      savedAt: new Date(),
    };
    fallbackSavedHotels.get(userId).set(hotelId, entry);
    return entry;
  },

  async removeSavedHotel(userId, hotelId) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.savedHotel.deleteMany({ where: { userId, hotelId } });
      return true;
    }
    fallbackSavedHotels.get(userId)?.delete(hotelId);
    return true;
  },

  // --- SEARCH HISTORY & ANALYTICS ---
  async recordSearchHistory({
    userId = null,
    searchSessionId = null,
    destination,
    checkInDate,
    checkOutDate,
    guests = 2,
    rooms = 1,
    stayType = 'All Stays',
    offersDisplayed = 0,
    eligibleOffers = 0,
  }) {
    ensureFallbackSeeded();
    const defaults = getDefaultTravelDates();
    const ci = new Date(checkInDate || defaults.checkIn);
    const co = new Date(checkOutDate || defaults.checkOut);
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.searchHistory.create({
        data: {
          userId,
          searchSessionId,
          destination: destination || 'India',
          checkInDate: Number.isNaN(ci.getTime()) ? new Date() : ci,
          checkOutDate: Number.isNaN(co.getTime()) ? new Date() : co,
          guests,
          rooms,
          stayType,
          offersDisplayed,
          eligibleOffers,
        },
      });
    }
    const entry = {
      id: `sh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId,
      searchSessionId,
      destination: destination || 'India',
      checkInDate: Number.isNaN(ci.getTime()) ? new Date() : ci,
      checkOutDate: Number.isNaN(co.getTime()) ? new Date() : co,
      guests,
      rooms,
      stayType,
      offersDisplayed,
      eligibleOffers,
      createdAt: new Date(),
    };
    fallbackSearchHistory.unshift(entry);
    return entry;
  },

  async updateSearchHistoryMetrics(searchSessionId, { offersDisplayed = 0, eligibleOffers = 0 }) {
    if (!searchSessionId) return null;
    if (usePostgres()) {
      const prisma = getPrismaClient();
      const latest = await prisma.searchHistory.findFirst({
        where: { searchSessionId },
        orderBy: { createdAt: 'desc' },
      });
      if (!latest) return null;
      return prisma.searchHistory.update({
        where: { id: latest.id },
        data: { offersDisplayed, eligibleOffers },
      });
    }
    const found = fallbackSearchHistory.find((s) => s.searchSessionId === searchSessionId);
    if (found) {
      found.offersDisplayed = offersDisplayed;
      found.eligibleOffers = eligibleOffers;
    }
    return found || null;
  },

  async getSearchHistory(userId, limit = 15) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.searchHistory.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    }
    return fallbackSearchHistory.filter((s) => s.userId === userId).slice(0, limit);
  },

  // --- BOOKING REFERRALS & CLICK TRACKING ---
  async findRecentDuplicateClick({ userId = null, anonymousSessionId = null, searchSessionId = null, hotelId, providerId, offerId = null, windowMs = 15000 }) {
    const actor = userId || anonymousSessionId || null;
    if (!actor && !searchSessionId) return null;
    const cutoff = new Date(Date.now() - windowMs);

    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.bookingReferral.findFirst({
        where: {
          createdAt: { gte: cutoff },
          hotelId,
          providerId,
          ...(offerId ? { offerId } : {}),
          ...(searchSessionId ? { searchSessionId } : {}),
          ...(userId ? { userId } : anonymousSessionId ? { anonymousSessionId } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    return (
      fallbackReferrals.find((r) => {
        if (new Date(r.createdAt) < cutoff) return false;
        if (r.hotelId !== hotelId || r.providerId !== providerId) return false;
        if (offerId && r.offerId !== offerId) return false;
        if (searchSessionId && r.searchSessionId !== searchSessionId) return false;
        if (userId && r.userId !== userId) return false;
        if (!userId && anonymousSessionId && r.anonymousSessionId !== anonymousSessionId) return false;
        return true;
      }) || null
    );
  },

  async createReferral(payload) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      // Ensure referenced hotel exists before inserting BookingReferral (satisfies booking_referrals_hotel_id_fkey)
      await prisma.hotel.upsert({
        where: { id: payload.hotelId },
        create: {
          id: payload.hotelId,
          providerId: payload.providerId || payload.hotelId.split('__')[0] || 'unknown',
          providerHotelId: payload.providerHotelId || payload.hotelId.split('__')[1] || payload.hotelId,
          hotelName: payload.hotelName || payload.hotelId,
          address: '',
          city: payload.destination || '',
          country: 'India',
        },
        update: {},
      });
      return prisma.bookingReferral.create({
        data: {
          userId: payload.userId || null,
          anonymousSessionId: payload.anonymousSessionId || null,
          searchSessionId: payload.searchSessionId || null,
          hotelId: payload.hotelId,
          providerId: payload.providerId || '',
          providerHotelId: payload.providerHotelId || '',
          offerId: payload.offerId || null,
          bookingProvider: payload.bookingProvider,
          roomType: payload.roomType || null,
          originalPrice: payload.originalPrice ?? null,
          totalPriceInr: payload.totalPriceInr ?? null,
          updatedPriceInr: payload.updatedPriceInr ?? null,
          priceChanged: Boolean(payload.priceChanged),
          currency: payload.currency || 'INR',
          checkIn: payload.checkIn || null,
          checkOut: payload.checkOut || null,
          outboundUrl: payload.outboundUrl || null,
          redirectStatus: payload.redirectStatus || 'REDIRECTED',
          isConfirmedBooking: false, // Never mark a referral click as a confirmed booking
          confirmedCommission: null,
          status: payload.status || 'Outbound Referral Logged',
        },
      });
    }
    const entry = {
      id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: payload.userId || null,
      anonymousSessionId: payload.anonymousSessionId || null,
      searchSessionId: payload.searchSessionId || null,
      hotelId: payload.hotelId,
      providerId: payload.providerId || '',
      providerHotelId: payload.providerHotelId || '',
      offerId: payload.offerId || null,
      hotelName: payload.hotelName || payload.hotelId,
      destination: payload.destination || '',
      bookingProvider: payload.bookingProvider,
      roomType: payload.roomType || null,
      originalPrice: payload.originalPrice ?? null,
      totalPriceInr: payload.totalPriceInr ?? null,
      updatedPriceInr: payload.updatedPriceInr ?? null,
      priceChanged: Boolean(payload.priceChanged),
      currency: payload.currency || 'INR',
      checkIn: payload.checkIn || null,
      checkOut: payload.checkOut || null,
      outboundUrl: payload.outboundUrl || null,
      redirectStatus: payload.redirectStatus || 'REDIRECTED',
      isConfirmedBooking: false,
      confirmedCommission: null,
      status: payload.status || 'Outbound Referral Logged',
      createdAt: new Date(),
    };
    fallbackReferrals.unshift(entry);
    return entry;
  },

  async findReferralById(id) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.bookingReferral.findUnique({ where: { id } });
    }
    return fallbackReferrals.find((r) => r.id === id) || null;
  },

  async getUserReferrals(userId) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.bookingReferral.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
      });
    }
    return fallbackReferrals.filter((r) => r.userId === userId);
  },

  async deleteReferral(userId, referralId) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.bookingReferral.deleteMany({ where: { id: referralId, userId } });
      return true;
    }
    const idx = fallbackReferrals.findIndex((r) => r.id === referralId && r.userId === userId);
    if (idx >= 0) fallbackReferrals.splice(idx, 1);
    return true;
  },

  async recordAnalyticsEvent(event) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.analyticsEvent.create({
        data: {
          eventType: event.eventType,
          searchSessionId: event.searchSessionId || null,
          anonymousSessionId: event.anonymousSessionId || null,
          userId: event.userId || null,
          hotelId: event.hotelId || null,
          providerId: event.providerId || null,
          offerId: event.offerId || null,
          metadata: event.metadata || {},
        },
      });
    }
    const entry = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      eventType: event.eventType,
      searchSessionId: event.searchSessionId || null,
      anonymousSessionId: event.anonymousSessionId || null,
      userId: event.userId || null,
      hotelId: event.hotelId || null,
      providerId: event.providerId || null,
      offerId: event.offerId || null,
      metadata: event.metadata || {},
      createdAt: new Date(),
    };
    fallbackAnalyticsEvents.unshift(entry);
    return entry;
  },

  async getStartupAnalytics() {
    ensureFallbackSeeded();
    let searches = fallbackSearchHistory;
    let referrals = fallbackReferrals;
    let events = fallbackAnalyticsEvents;

    if (usePostgres()) {
      const prisma = getPrismaClient();
      [searches, referrals, events] = await Promise.all([
        prisma.searchHistory.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
        prisma.bookingReferral.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
        prisma.analyticsEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
      ]);
    }

    const totalHotelSearches = searches.length;
    const totalOffersDisplayed = searches.reduce((sum, s) => sum + Number(s.offersDisplayed || 0), 0);
    const totalEligibleOffers = searches.reduce((sum, s) => sum + Number(s.eligibleOffers || 0), 0);
    const offerViews = events.filter((e) => e.eventType === 'offer_view').length;
    const outboundClicksAll = referrals.length;
    const successfulRedirects = referrals.filter((r) => r.redirectStatus === 'REDIRECTED').length;

    const ctrPct =
      totalOffersDisplayed > 0
        ? Number(((successfulRedirects / totalOffersDisplayed) * 100).toFixed(2))
        : 0;
    const searchToClickConversionPct =
      totalHotelSearches > 0
        ? Number(((successfulRedirects / totalHotelSearches) * 100).toFixed(2))
        : 0;

    const destCounts = new Map();
    for (const s of searches) {
      const key = s.destination || 'Unknown';
      destCounts.set(key, (destCounts.get(key) || 0) + 1);
    }

    const hotelClickCounts = new Map();
    const providerClickCounts = new Map();
    const redirectStatusBreakdown = new Map();
    for (const r of referrals) {
      hotelClickCounts.set(r.hotelId, (hotelClickCounts.get(r.hotelId) || 0) + 1);
      providerClickCounts.set(r.providerId || 'unknown', (providerClickCounts.get(r.providerId || 'unknown') || 0) + 1);
      const st = r.redirectStatus || 'UNKNOWN';
      redirectStatusBreakdown.set(st, (redirectStatusBreakdown.get(st) || 0) + 1);
    }

    const confirmedBookings = referrals.filter((r) => r.isConfirmedBooking).length;
    const confirmedCommissions = referrals.reduce(
      (sum, r) => (typeof r.confirmedCommission === 'number' ? sum + r.confirmedCommission : sum),
      0
    );

    return {
      metrics: {
        totalHotelSearches,
        totalOffersDisplayed,
        eligibleOffers: totalEligibleOffers,
        offerViews,
        outboundClickAttempts: outboundClicksAll,
        outboundProviderClicks: successfulRedirects,
        clickThroughRatePct: ctrPct,
        searchToClickRatePct: searchToClickConversionPct,
        confirmedBookings, // Strictly 0 unless verified via supplier conversion webhook
        confirmedCommissions: confirmedBookings > 0 ? confirmedCommissions : null,
        conversionTrackingNote:
          'Confirmed bookings and affiliate commissions remain 0 / unavailable until an affiliate partner webhook reports actual completed reservations. Clicks represent outbound referrals only.',
      },
      mostSearchedDestinations: Array.from(destCounts.entries())
        .map(([destination, count]) => ({ destination, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
      mostClickedHotels: Array.from(hotelClickCounts.entries())
        .map(([hotelId, clicks]) => ({ hotelId, clicks }))
        .sort((a, b) => b.clicks - a.clicks)
        .slice(0, 10),
      providerClicks: Object.fromEntries(providerClickCounts),
      redirectStatusBreakdown: Object.fromEntries(redirectStatusBreakdown),
      recentReferrals: referrals.slice(0, 20),
    };
  },

  // --- AI RECOMMENDATIONS LOG ---
  async recordAiRecommendation({ userId = null, recommendationType, destination, queryPrompt = null, recommendationData, providerUsed, isFallback }) {
    ensureFallbackSeeded();
    if (usePostgres()) {
      const prisma = getPrismaClient();
      return prisma.aIRecommendation.create({
        data: {
          userId,
          recommendationType,
          destination,
          queryPrompt,
          recommendationData,
          providerUsed,
          isFallback,
        },
      });
    }
    const entry = {
      id: `ai-${Date.now()}`,
      userId,
      recommendationType,
      destination,
      queryPrompt,
      recommendationData,
      providerUsed,
      isFallback,
      createdAt: new Date(),
    };
    fallbackAiRecommendations.unshift(entry);
    return entry;
  },

  // --- PERSISTENT AI CONVERSATIONS (Phase D) ---
  async pruneExpiredConversations() {
    const now = new Date();
    for (const [cid, conv] of fallbackConversations.entries()) {
      if (new Date(conv.expiresAt) <= now) {
        fallbackConversations.delete(cid);
      }
    }
    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.aIConversation.deleteMany({ where: { expiresAt: { lte: now } } }).catch(() => {});
    }
  },

  async createOrGetConversation(conversationId, userId = null, { ttlMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
    await this.pruneExpiredConversations();
    const now = new Date();
    const nextExpiry = new Date(now.getTime() + ttlMs);

    if (usePostgres()) {
      const prisma = getPrismaClient();
      if (conversationId) {
        const existing = await prisma.aIConversation.findUnique({
          where: { id: conversationId },
          include: { messages: { orderBy: { createdAt: 'asc' } } },
        });
        if (existing) {
          if (existing.expiresAt <= now) {
            await prisma.aIConversation.delete({ where: { id: conversationId } }).catch(() => {});
          } else {
            if (existing.userId && existing.userId !== userId) {
              const err = new Error('Unauthorized access to conversation history.');
              err.statusCode = 403;
              err.code = 'FORBIDDEN';
              throw err;
            }
            if (userId && !existing.userId) {
              await prisma.aIConversation.update({
                where: { id: conversationId },
                data: { userId, lastActivityAt: now, expiresAt: nextExpiry },
              });
              existing.userId = userId;
            }
            return existing;
          }
        }
      }

      return prisma.aIConversation.create({
        data: {
          id: conversationId || `conv_${crypto.randomUUID()}`,
          userId: userId || null,
          state: {},
          lastActivityAt: now,
          expiresAt: nextExpiry,
        },
        include: { messages: true },
      });
    }

    if (conversationId && fallbackConversations.has(conversationId)) {
      const existing = fallbackConversations.get(conversationId);
      if (existing.userId && existing.userId !== userId) {
        const err = new Error('Unauthorized access to conversation history.');
        err.statusCode = 403;
        err.code = 'FORBIDDEN';
        throw err;
      }
      if (userId && !existing.userId) {
        existing.userId = userId;
      }
      existing.lastActivityAt = now.toISOString();
      existing.expiresAt = nextExpiry.toISOString();
      return existing;
    }

    const entry = {
      id: conversationId || `conv_${crypto.randomUUID()}`,
      userId: userId || null,
      state: {},
      lastActivityAt: now.toISOString(),
      expiresAt: nextExpiry.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      messages: [],
    };
    fallbackConversations.set(entry.id, entry);
    return entry;
  },

  async appendConversationMessage(
    conversationId,
    { role, content, extractedRequirements = null, hotelIds = [], nextState = null, maxHistoryTurns = 12, ttlMs = 7 * 24 * 60 * 60 * 1000 }
  ) {
    const now = new Date();
    const nextExpiry = new Date(now.getTime() + ttlMs);
    const boundedContent = String(content || '').slice(0, 4000);

    if (usePostgres()) {
      const prisma = getPrismaClient();
      await prisma.aIConversationMessage.create({
        data: {
          conversationId,
          role,
          content: boundedContent,
          extractedRequirements: extractedRequirements || undefined,
          hotelIds: Array.isArray(hotelIds) ? hotelIds : [],
        },
      });
      return prisma.aIConversation.update({
        where: { id: conversationId },
        data: {
          ...(nextState ? { state: nextState } : {}),
          lastActivityAt: now,
          expiresAt: nextExpiry,
        },
        include: { messages: { orderBy: { createdAt: 'asc' } } },
      });
    }

    const conv = fallbackConversations.get(conversationId);
    if (!conv) return null;
    conv.messages.push({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role,
      content: boundedContent,
      extractedRequirements,
      hotelIds: Array.isArray(hotelIds) ? hotelIds : [],
      timestamp: now.toISOString(),
      createdAt: now.toISOString(),
    });
    const maxMsgs = maxHistoryTurns * 2;
    if (conv.messages.length > maxMsgs) {
      conv.messages = conv.messages.slice(-maxMsgs);
    }
    if (nextState) {
      conv.state = nextState;
    }
    conv.lastActivityAt = now.toISOString();
    conv.expiresAt = nextExpiry.toISOString();
    conv.updatedAt = now.toISOString();
    return conv;
  },

  async getConversationSnapshot(conversationId, userId = null, { page = 1, limit = 50 } = {}) {
    await this.pruneExpiredConversations();
    if (!conversationId) return null;

    let conv = null;
    if (usePostgres()) {
      const prisma = getPrismaClient();
      conv = await prisma.aIConversation.findUnique({
        where: { id: conversationId },
        include: { messages: { orderBy: { createdAt: 'asc' } } },
      });
    } else {
      conv = fallbackConversations.get(conversationId) || null;
    }

    if (!conv) return null;
    if (conv.userId && conv.userId !== userId) {
      const err = new Error('Unauthorized access to conversation history.');
      err.statusCode = 403;
      err.code = 'FORBIDDEN';
      throw err;
    }

    const allMessages = (conv.messages || []).map((m) => ({
      ...m,
      timestamp: m.timestamp || m.createdAt || null,
    }));
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
    const totalMessages = allMessages.length;
    const totalPages = Math.max(1, Math.ceil(totalMessages / safeLimit));
    const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1));
    const start = (safePage - 1) * safeLimit;
    const pagedMessages = allMessages.slice(start, start + safeLimit);

    return {
      conversationId: conv.id,
      state: conv.state || {},
      messages: pagedMessages,
      pagination: {
        page: safePage,
        limit: safeLimit,
        totalMessages,
        totalPages,
      },
      lastActivityAt: conv.lastActivityAt,
      expiresAt: conv.expiresAt,
      updatedAt: conv.updatedAt,
    };
  },
};
