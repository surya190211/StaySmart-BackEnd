import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env.js';
import { hasConfiguredDatabaseUrl } from '../src/db/prisma.js';

/**
 * Promotes an existing PostgreSQL user to role="admin" by email.
 * Never creates a user and never uses the in-memory dev fallback store.
 */
export async function promoteUserToAdmin(
  email,
  { databaseUrl = env.databaseUrl, prismaClient = null } = {}
) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Usage: node scripts/makeAdmin.js <user-email>. A valid email address is required.');
  }

  if (!hasConfiguredDatabaseUrl(databaseUrl)) {
    throw new Error(
      'Database is unavailable: DATABASE_URL is missing or invalid for PostgreSQL. Refusing dev fallback store.'
    );
  }

  const prisma =
    prismaClient ||
    new PrismaClient({
      datasources: { db: { url: databaseUrl } },
      log: ['error'],
    });

  try {
    try {
      await prisma.$connect();
    } catch (err) {
      throw new Error(`Database unavailable: could not connect to PostgreSQL (${err.code || err.message}).`);
    }

    const existing = await prisma.user.findUnique({
      where: { email: cleanEmail },
      select: { id: true, email: true, role: true },
    });

    if (!existing) {
      throw new Error(`User not found in PostgreSQL for email: ${cleanEmail}. No user was created.`);
    }

    if (existing.role === 'admin') {
      return { promoted: false, alreadyAdmin: true, user: existing };
    }

    const updated = await prisma.user.update({
      where: { id: existing.id },
      data: { role: 'admin' },
      select: { id: true, email: true, role: true },
    });

    return { promoted: true, alreadyAdmin: false, user: updated };
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function runCli() {
  const emailArg = process.argv[2];
  try {
    const result = await promoteUserToAdmin(emailArg);
    if (result.alreadyAdmin) {
      console.log(`User ${result.user.email} (${result.user.id}) already has role="admin".`);
    } else {
      console.log(`Promoted user ${result.user.email} (${result.user.id}) to role="${result.user.role}".`);
    }
  } catch (err) {
    console.error(`[makeAdmin] ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
