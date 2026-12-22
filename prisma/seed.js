import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

dotenv.config();

const prisma = new PrismaClient();

/**
 * Seeds ONLY non-fictional reference user account for authentication testing.
 * Strictly zero fictional hotels, zero fictional prices, and zero fake offers are seeded.
 */
async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_SEED !== 'true') {
    throw new Error(
      'Refusing to seed development demo credentials in NODE_ENV=production. Pass ALLOW_PROD_SEED=true only if explicitly intended.'
    );
  }
  console.log('Seeding StaySmart reference user (no fictional hotels seeded)...');

  const demoPassword = await bcrypt.hash('staysmart123', 10);
  const demoUser = await prisma.user.upsert({
    where: { email: 'elena.rostova@studio-mail.com' },
    create: {
      fullName: 'Elena Rostova',
      email: 'elena.rostova@studio-mail.com',
      hashedPassword: demoPassword,
      phoneNumber: '+91 98201 44510',
      dpdpConsentAt: new Date(),
      profile: {
        create: {
          preferredCurrency: 'INR',
          preferredDestinations: ['Jaipur', 'Udaipur', 'Goa'],
          travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
          budgetPreferences: { minPriceInr: 3000, maxPriceInr: 20000 },
        },
      },
    },
    update: {},
  });

  console.log(`Seeded reference user ${demoUser.email}. Hotel inventory requires live authorized provider credentials.`);
}

main()
  .catch((err) => {
    console.error('Seed error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
