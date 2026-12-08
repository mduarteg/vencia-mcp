/** Browser sessions: an opaque random token in an HttpOnly cookie; only its hash is stored. */
import { and, eq, gt, lt } from "drizzle-orm";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { webSessions } from "@/lib/db/schema";
import type { Db } from "@/lib/payments/webhook";
import { isAppUser, type AppUser } from "./users";

export const SESSION_COOKIE = "vencia_session";
export const SESSION_TTL_S = 12 * 3600;
const PREFIX = "vs_";

export async function createWebSession(db: Db, user: AppUser, now = new Date()): Promise<string> {
  const token = randomToken(PREFIX);
  await db.delete(webSessions).where(lt(webSessions.expiresAt, now));
  await db.insert(webSessions).values({
    tokenHash: sha256Hex(token),
    user,
    expiresAt: new Date(now.getTime() + SESSION_TTL_S * 1000),
  });
  return token;
}

export async function findWebSessionUser(db: Db, token: string | undefined, now = new Date()): Promise<AppUser | null> {
  if (!token || !token.startsWith(PREFIX)) return null;
  const [row] = await db
    .select({ user: webSessions.user })
    .from(webSessions)
    .where(and(eq(webSessions.tokenHash, sha256Hex(token)), gt(webSessions.expiresAt, now)))
    .limit(1);
  return row && isAppUser(row.user) ? row.user : null;
}

export async function deleteWebSession(db: Db, token: string | undefined): Promise<void> {
  if (!token) return;
  await db.delete(webSessions).where(eq(webSessions.tokenHash, sha256Hex(token)));
}

/** Only same-origin relative paths ("/x", not "//x" or "/\\x") are valid return targets. */
export function safeReturnPath(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length > 4000) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f]/.test(raw)) return fallback;
  return raw;
}
