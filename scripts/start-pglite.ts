import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const port = Number.parseInt(process.env.PGLITE_PORT ?? "5432", 10);
const host = process.env.PGLITE_HOST ?? "127.0.0.1";
const dataDir = resolve(process.cwd(), "data/pglite-data");

mkdirSync(dataDir, { recursive: true });

const db = new PGlite(dataDir);
await db.waitReady;

// Apply initial migration idempotently if User table doesn't exist
const check = await db.query<{ exists: boolean }>(
  `SELECT EXISTS (
     SELECT FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = 'User'
   ) AS exists`
);

if (!check.rows[0]?.exists) {
  const migrationPath = resolve(
    process.cwd(),
    "packages/database/prisma/migrations/20261221000000_init/migration.sql"
  );
  if (existsSync(migrationPath)) {
    const sql = readFileSync(migrationPath, "utf8");
    await db.exec(sql);
    console.log("[pglite] Applied initial Prisma SQL migration.");
  }
}

const server = new PGLiteSocketServer({ db, port, host });
await server.start();
console.log(
  `[pglite] Embedded PostgreSQL TCP server ready at postgresql://postgres:postgres@${host}:${port}/postgres?sslmode=disable`
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      await server.stop();
      await db.close();
      process.exit(0);
    })();
  });
}
