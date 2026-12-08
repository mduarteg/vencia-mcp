/**
 * Two fixed accounts, no user table: the business owner and the judges' test user.
 * Login names are what people type (Spanish); internal ids are English.
 */
import { safeEqual } from "@/lib/crypto";

export type AppUser = "owner" | "judge";

export const LOGIN_NAMES: Record<string, AppUser> = { dueno: "owner", "dueño": "owner", jurado: "judge" };

export const USER_LABELS: Record<AppUser, string> = { owner: "dueño", judge: "jurado" };

export function isAppUser(value: unknown): value is AppUser {
  return value === "owner" || value === "judge";
}

function passwordFor(user: AppUser): string {
  return (user === "owner" ? process.env.OWNER_PASSWORD : process.env.JUDGE_PASSWORD) ?? "";
}

/** null when the name is unknown, the password is wrong, or that account has no password set. */
export function checkCredentials(loginName: string, password: string): AppUser | null {
  const user = LOGIN_NAMES[loginName.trim().toLowerCase()];
  if (!user) {
    safeEqual(password, "x"); // keep timing similar for unknown names
    return null;
  }
  const expected = passwordFor(user);
  // An empty password in the environment must never authenticate (compose defaults to "").
  if (expected.length === 0 || password.length === 0) return null;
  return safeEqual(password, expected) ? user : null;
}
