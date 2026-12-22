import { Router } from 'express';
import { checkDatabaseHealth } from '../db/prisma.js';
import { getHotelProviderStatus, verifyConfiguredProviders } from '../providers/hotels/hotelProviderFactory.js';
import { getAiProviderStatus } from '../providers/ai/aiProviderFactory.js';
import { aiService } from '../ai/aiService.js';
import { getMapsProviderStatus } from '../providers/maps/mapsProviderFactory.js';
import { INDIA_CONFIG } from '../config/indiaConfig.js';
import { getFxStatus } from '../utils/currency.js';

const router = Router();

router.get('/', async (req, res) => {
  if (req.query.verify === 'true') {
    await verifyConfiguredProviders({ force: true }).catch(() => {});
  }

  const database = await checkDatabaseHealth();
  const isDbBroken = database.state === 'disconnected' || database.state === 'unavailable';
  const httpStatus = isDbBroken ? 503 : 200;

  return res.status(httpStatus).json({
    status: isDbBroken ? 'degraded' : 'ok',
    service: 'StaySmart Backend API',
    version: 'v1',
    timestamp: new Date().toISOString(),
    localization: {
      ...INDIA_CONFIG,
      fx: getFxStatus(),
    },
    database,
    providers: {
      hotels: getHotelProviderStatus(),
      ai: {
        ...getAiProviderStatus(),
        capabilities: aiService.getCapabilities(),
      },
      maps: getMapsProviderStatus(),
    },
  });
});

export default router;
