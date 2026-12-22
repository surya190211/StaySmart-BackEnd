import { env, validateEnvironment } from './config/env.js';
import { disconnectDatabase, initializeDatabase } from './db/prisma.js';
import { verifyConfiguredProviders } from './providers/hotels/hotelProviderFactory.js';
import { refreshExchangeRates } from './utils/currency.js';
import { createApp } from './app.js';

async function startServer() {
  const validation = validateEnvironment();
  for (const err of validation.errors) {
    console.error(`[StaySmart Env Error] ${err}`);
  }
  for (const warn of validation.warnings) {
    console.warn(`[StaySmart Env Notice] ${warn}`);
  }

  await initializeDatabase();
  await Promise.all([
    verifyConfiguredProviders().catch(() => {}),
    refreshExchangeRates().catch(() => {}),
  ]);

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.info(`StaySmart Backend API running at http://localhost:${env.port}/api/v1/health`);
  });

  const shutdown = async (signal) => {
    console.info(`[StaySmart] Received ${signal}. Closing HTTP server and database connections...`);
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start StaySmart backend:', err);
  process.exit(1);
});
