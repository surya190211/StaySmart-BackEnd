import { Router } from 'express';
import {
  aiAssistantSchema,
  aiChatSchema,
  aiNearbySchema,
  aiRecommendationSchema,
  aiSearchSchema,
} from '../utils/validation.js';
import { aiService } from '../ai/aiService.js';
import {
  findNearbyVerifiedStays,
  getCachedVerifiedHotel,
} from '../providers/hotels/hotelProviderFactory.js';
import { getActiveMapsProvider } from '../providers/maps/mapsProviderFactory.js';
import { optionalAuth } from '../middleware/authMiddleware.js';
import { aiLimiter } from '../middleware/rateLimiter.js';

const router = Router();
router.use(aiLimiter);

// GET /api/v1/ai/capabilities - Feature & provider capability summary (no secrets exposed)
router.get('/capabilities', async (req, res, next) => {
  try {
    if (req.query.verify === 'true') {
      const caps = await aiService.verifyCapabilities();
      return res.json(caps);
    }
    return res.json(aiService.getCapabilities());
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/ai/search
// Workflow: User request -> AI extracts structured preferences -> Backend retrieves real inventory -> Comparison scores -> Frontend displays verified hotels
router.post('/search', optionalAuth, async (req, res, next) => {
  try {
    const { query, checkIn, checkOut } = aiSearchSchema.parse(req.body);
    const result = await aiService.naturalLanguageSearch({
      query,
      checkIn,
      checkOut,
      user: req.user || null,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/ai/recommendations - AI ranks ONLY verified hotel records returned by backend inventory
router.post('/recommendations', optionalAuth, async (req, res, next) => {
  try {
    const params = aiRecommendationSchema.parse(req.body);
    const result = await aiService.recommendHotels(params, {
      user: req.user || null,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/ai/chat - Multi-turn conversational AI travel assistant grounded in verified inventory
router.post('/chat', optionalAuth, async (req, res, next) => {
  try {
    const payload = aiChatSchema.parse(req.body);
    const result = await aiService.chatAssistant(payload, {
      user: req.user || null,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/ai/travel-assistant - Backwards-compatible assistant endpoint powered by central aiService
router.post('/travel-assistant', optionalAuth, async (req, res, next) => {
  try {
    const payload = aiAssistantSchema.parse(req.body);
    const result = await aiService.chatAssistant(payload, {
      user: req.user || null,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// GET /api/v1/ai/conversations/:id - Retrieve multi-turn conversation history with pagination & user isolation
router.get('/conversations/:id', optionalAuth, async (req, res, next) => {
  try {
    const snapshot = await aiService.getConversation(req.params.id, req.user?.id || null, {
      page: req.query.page,
      limit: req.query.limit,
    });
    if (!snapshot) {
      return res.status(404).json({
        error: {
          code: 'CONVERSATION_NOT_FOUND',
          message: 'Conversation session was not found or has expired.',
        },
      });
    }
    return res.json(snapshot);
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/ai/nearby-recommendations - Verified nearby places ONLY from authorized Maps/Places provider
router.post('/nearby-recommendations', optionalAuth, async (req, res, next) => {
  try {
    const { hotelId, destination, radius, category } = aiNearbySchema.parse(req.body);
    const cachedHotel = hotelId ? getCachedVerifiedHotel(hotelId) : null;
    const maps = getActiveMapsProvider();

    let coords =
      cachedHotel && typeof cachedHotel.latitude === 'number'
        ? { latitude: cachedHotel.latitude, longitude: cachedHotel.longitude }
        : null;

    const targetDestination = destination || cachedHotel?.city || 'Jaipur, Rajasthan, India';
    if (!coords) {
      coords = await maps.geocodeDestination(targetDestination).catch(() => null);
    }

    let places = [];
    let stays = [];
    let mapsError = null;
    if (coords && (category === 'all' || category === 'stays')) {
      stays = findNearbyVerifiedStays({
        latitude: coords.latitude,
        longitude: coords.longitude,
        excludeHotelId: cachedHotel?.internalHotelId || null,
        radiusMetres: radius,
        maxNightlyInr: cachedHotel?.lowestNightlyInr ?? null,
        limit: 6,
      });
    }
    if (coords && category !== 'stays') {
      try {
        places = await maps.getNearbyPlaces({
          latitude: coords.latitude,
          longitude: coords.longitude,
          radius,
          category: category === 'travel_tips' ? 'all' : category,
        });
      } catch (err) {
        mapsError = {
          code: err.code || 'MAPS_PROVIDER_NOT_CONFIGURED',
          message: err.message,
        };
      }
    }

    return res.json({
      anchor: cachedHotel
        ? {
            hotelId: cachedHotel.internalHotelId,
            name: cachedHotel.hotelName,
            city: cachedHotel.city,
            country: cachedHotel.country,
          }
        : {
            hotelId: null,
            name: targetDestination,
            city: targetDestination.split(',')[0].trim(),
            country: 'India',
          },
      radius,
      category,
      stays,
      places,
      mapsError,
      notice: mapsError
        ? mapsError.message
        : 'Verified nearby places retrieved from Google Places API.',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
