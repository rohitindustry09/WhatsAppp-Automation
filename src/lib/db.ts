import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * The website and the WhatsApp worker are two programs sharing one SQLite file. Each uses one connection and waits
 * (up to 20 s) for the other's write instead of failing with "database is locked", and the file runs in WAL mode
 * so reading never blocks writing. Settings already in DATABASE_URL are left alone.
 */
function databaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("file:") || url.includes("connection_limit")) return undefined;
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=1&socket_timeout=20`;
}

function create(): PrismaClient {
  const url = databaseUrl();
  const client = url ? new PrismaClient({ datasources: { db: { url } } }) : new PrismaClient();
  if (url) {
    // Persistent once set; failing to set it (a read-only file, say) must never stop the app.
    void client.$queryRawUnsafe("PRAGMA journal_mode=WAL").catch(() => undefined);
    void client.$queryRawUnsafe("PRAGMA busy_timeout=20000").catch(() => undefined);
  }
  return client;
}

export const db = globalForPrisma.prisma ?? create();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;
