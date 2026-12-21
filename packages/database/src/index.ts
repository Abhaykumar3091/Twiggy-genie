import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  __twiggyPrisma?: PrismaClient;
};

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient({
    ...(databaseUrl ? { datasources: { db: { url: databaseUrl } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

export function getPrisma(): PrismaClient {
  if (!globalForPrisma.__twiggyPrisma) {
    globalForPrisma.__twiggyPrisma = createPrismaClient();
  }
  return globalForPrisma.__twiggyPrisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (globalForPrisma.__twiggyPrisma) {
    await globalForPrisma.__twiggyPrisma.$disconnect();
    globalForPrisma.__twiggyPrisma = undefined;
  }
}
