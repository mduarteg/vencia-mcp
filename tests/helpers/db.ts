import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";
import type { Db } from "@/lib/payments/webhook";

/** In-process Postgres with the real migrations. */
export async function createTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const pg = new PGlite();
  const pgDb = drizzle(pg, { schema });
  await migrate(pgDb, { migrationsFolder: "drizzle" });
  return { db: pgDb as unknown as Db, close: () => pg.close() };
}

export async function truncateAll(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE audit_log, webhook_events, payments, push_charges, jobs, clients, confirmations, oauth_clients, oauth_codes, oauth_tokens, web_sessions RESTART IDENTITY CASCADE`,
  );
}
