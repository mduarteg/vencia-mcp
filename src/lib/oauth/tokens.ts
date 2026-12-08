/**
 * Authorization codes and tokens (adapted from MAE Virtual). Only hashes are stored.
 * - Codes: single use, 10 minutes, PKCE S256. Reusing a code revokes every token issued from it.
 * - Access tokens: 1 hour. Refresh tokens: 30 days, rotated on each use; reusing a rotated one
 *   revokes the whole family.
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { isAppUser, type AppUser } from "@/lib/auth/users";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { oauthCodes, oauthTokens } from "@/lib/db/schema";
import type { Db } from "@/lib/payments/webhook";
import { OAuthError } from "./errors";
import { verifyS256 } from "./pkce";

export const AUTHORIZATION_CODE_TTL_S = 600;
export const ACCESS_TOKEN_TTL_S = 3600;
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 3600;

const CODE_PREFIX = "vencia_cd_";
const ACCESS_PREFIX = "vencia_at_";
const REFRESH_PREFIX = "vencia_rt_";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export interface IssueCodeInput {
  clientId: string;
  user: AppUser;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
}

export async function issueAuthorizationCode(db: Db, input: IssueCodeInput, now = new Date()): Promise<string> {
  const code = randomToken(CODE_PREFIX);
  await db.insert(oauthCodes).values({
    codeHash: sha256Hex(code),
    ...input,
    expiresAt: new Date(now.getTime() + AUTHORIZATION_CODE_TTL_S * 1000),
  });
  return code;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

async function insertTokenPair(
  ex: Executor,
  base: { clientId: string; user: AppUser; familyId: string; resource: string; parentId?: number | null },
  now: Date,
): Promise<TokenPair> {
  const refreshToken = randomToken(REFRESH_PREFIX);
  const accessToken = randomToken(ACCESS_PREFIX);
  const [refresh] = await ex
    .insert(oauthTokens)
    .values({
      ...base,
      parentId: base.parentId ?? null,
      tokenHash: sha256Hex(refreshToken),
      kind: "refresh",
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_S * 1000),
    })
    .returning({ id: oauthTokens.id });
  await ex.insert(oauthTokens).values({
    ...base,
    parentId: refresh.id,
    tokenHash: sha256Hex(accessToken),
    kind: "access",
    expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_S * 1000),
  });
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_S };
}

async function revokeFamily(ex: Executor, familyId: string): Promise<void> {
  await ex
    .update(oauthTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(oauthTokens.familyId, familyId), isNull(oauthTokens.revokedAt)));
}

const invalidGrant = (what: string) => new OAuthError("invalid_grant", `The ${what} is invalid, expired or already used`);

export interface ExchangeCodeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  resource?: string;
}

export async function exchangeAuthorizationCode(db: Db, input: ExchangeCodeInput, now = new Date()): Promise<TokenPair> {
  const codeHash = sha256Hex(input.code);
  const [code] = await db
    .update(oauthCodes)
    .set({ consumedAt: now })
    .where(and(eq(oauthCodes.codeHash, codeHash), isNull(oauthCodes.consumedAt), gt(oauthCodes.expiresAt, now)))
    .returning();
  if (!code) {
    const [existing] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, codeHash)).limit(1);
    if (existing?.consumedAt) await revokeFamily(db, `code:${existing.id}`);
    throw invalidGrant("authorization code");
  }
  if (
    code.clientId !== input.clientId ||
    code.redirectUri !== input.redirectUri ||
    !verifyS256(input.codeVerifier, code.codeChallenge) ||
    !isAppUser(code.user)
  ) {
    throw invalidGrant("authorization code");
  }
  if (input.resource !== undefined && input.resource !== code.resource) {
    throw new OAuthError("invalid_target", "The resource does not match the authorization request");
  }
  return db.transaction((tx) =>
    insertTokenPair(
      tx,
      { clientId: code.clientId, user: code.user as AppUser, familyId: `code:${code.id}`, resource: code.resource },
      now,
    ),
  );
}

export async function rotateRefreshToken(
  db: Db,
  input: { refreshToken: string; clientId: string },
  now = new Date(),
): Promise<TokenPair> {
  if (!input.refreshToken.startsWith(REFRESH_PREFIX)) throw invalidGrant("refresh token");
  const [row] = await db
    .select()
    .from(oauthTokens)
    .where(and(eq(oauthTokens.tokenHash, sha256Hex(input.refreshToken)), eq(oauthTokens.kind, "refresh")))
    .limit(1);
  if (!row || row.clientId !== input.clientId || !isAppUser(row.user)) throw invalidGrant("refresh token");
  if (row.revokedAt || row.expiresAt <= now) throw invalidGrant("refresh token");
  if (row.rotatedAt) {
    await revokeFamily(db, row.familyId);
    throw invalidGrant("refresh token");
  }
  return db.transaction(async (tx) => {
    const [won] = await tx
      .update(oauthTokens)
      .set({ rotatedAt: now })
      .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.rotatedAt), isNull(oauthTokens.revokedAt)))
      .returning({ id: oauthTokens.id });
    if (!won) throw invalidGrant("refresh token");
    return insertTokenPair(
      tx,
      { clientId: row.clientId, user: row.user as AppUser, familyId: row.familyId, resource: row.resource, parentId: row.id },
      now,
    );
  });
}

export interface VerifiedAccessToken {
  user: AppUser;
  clientId: string;
  resource: string;
}

export async function verifyAccessToken(db: Db, token: string, now = new Date()): Promise<VerifiedAccessToken | null> {
  if (!token.startsWith(ACCESS_PREFIX)) return null;
  const [row] = await db
    .select()
    .from(oauthTokens)
    .where(and(eq(oauthTokens.tokenHash, sha256Hex(token)), eq(oauthTokens.kind, "access")))
    .limit(1);
  if (!row || row.revokedAt || row.expiresAt <= now || !isAppUser(row.user)) return null;
  return { user: row.user, clientId: row.clientId, resource: row.resource };
}

/** RFC 7009: unknown tokens and tokens of other clients are ignored silently. */
export async function revokeToken(db: Db, token: string, clientId: string): Promise<void> {
  if (!token.startsWith(ACCESS_PREFIX) && !token.startsWith(REFRESH_PREFIX)) return;
  const [row] = await db.select().from(oauthTokens).where(eq(oauthTokens.tokenHash, sha256Hex(token))).limit(1);
  if (!row || row.clientId !== clientId) return;
  if (row.kind === "access") {
    await db.update(oauthTokens).set({ revokedAt: sql`now()` }).where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.revokedAt)));
    return;
  }
  await revokeFamily(db, row.familyId);
}
