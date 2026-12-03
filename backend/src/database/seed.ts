/**
 * Development seed: two organizations with two users each.
 *
 *   npm run db:seed            (from backend/)
 *   npm --prefix backend run db:seed   (from the repository root)
 *
 * Safe to run repeatedly (upserts by slug and email). Refuses to run when
 * NODE_ENV=production. All demo users share SEED_DEMO_PASSWORD.
 */
import { existsSync } from 'node:fs';
import { PrismaLibSql } from '@prisma/adapter-libsql';
import { z } from 'zod';
import { hashPassword } from '../common/crypto/password';
import { envSchema } from '../config/env.schema';
import { ENV_FILE } from '../config/paths';
import { PrismaClient } from '../generated/prisma/client';

/** Documented development default; override with SEED_DEMO_PASSWORD. */
export const DEFAULT_DEMO_PASSWORD = 'IdentityHub-demo-2026';

export const DEMO_ORGANIZATIONS = [
  {
    slug: 'acme',
    name: 'Acme Corp',
    users: [
      { email: 'alice@acme.test', displayName: 'Alice Anders' },
      { email: 'bob@acme.test', displayName: 'Bob Brown' },
    ],
  },
  {
    slug: 'globex',
    name: 'Globex Inc',
    users: [
      { email: 'carol@globex.test', displayName: 'Carol Chen' },
      { email: 'dave@globex.test', displayName: 'Dave Diaz' },
    ],
  },
] as const;

const seedEnvSchema = envSchema.extend({
  SEED_DEMO_PASSWORD: z
    .string()
    .min(12, 'must be at least 12 characters')
    .default(DEFAULT_DEMO_PASSWORD),
});

/** Creates or updates the demo organizations and users. */
export async function seedDatabase(
  prisma: PrismaClient,
  demoPassword: string,
): Promise<{ organizations: number; users: number }> {
  let users = 0;
  for (const org of DEMO_ORGANIZATIONS) {
    const { id: organizationId } = await prisma.organization.upsert({
      where: { slug: org.slug },
      create: { slug: org.slug, name: org.name },
      update: { name: org.name },
    });
    for (const user of org.users) {
      const email = user.email.toLowerCase();
      const passwordHash = await hashPassword(demoPassword);
      await prisma.user.upsert({
        where: { email },
        create: {
          email,
          displayName: user.displayName,
          passwordHash,
          organizationId,
        },
        update: { displayName: user.displayName, passwordHash, organizationId },
      });
      users += 1;
    }
  }
  return { organizations: DEMO_ORGANIZATIONS.length, users };
}

async function main(): Promise<void> {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
  }
  const parsed = seedEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error(
      `Seed configuration error:\n${z.prettifyError(parsed.error)}`,
    );
    process.exitCode = 1;
    return;
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production') {
    console.error('Refusing to seed demo users: NODE_ENV is "production".');
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient({
    adapter: new PrismaLibSql({ url: env.DATABASE_URL }),
  });
  try {
    const result = await seedDatabase(prisma, env.SEED_DEMO_PASSWORD);
    console.log(
      `Seeded ${result.organizations} organizations and ${result.users} users into ${env.DATABASE_URL}`,
    );
  } catch (error) {
    if ((error as { code?: string }).code === 'P2021') {
      console.error(
        'Seed failed: database tables are missing. Run "npm run db:migrate" first.',
      );
    } else {
      console.error('Seed failed:', error);
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main();
}
