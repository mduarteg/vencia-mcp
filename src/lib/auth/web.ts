/** Session helpers for pages and server actions (reads the request cookie). */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { findWebSessionUser, SESSION_COOKIE } from "./sessions";
import type { AppUser } from "./users";

export async function currentUser(): Promise<AppUser | null> {
  await connection(); // request time: the session check compares against the current time
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return findWebSessionUser(getDb(), token);
}

/** The signed-in user, or a redirect to /entrar that comes back to `returnTo`. */
export async function requireUser(returnTo: string): Promise<AppUser> {
  const user = await currentUser();
  if (!user) redirect(`/entrar?next=${encodeURIComponent(returnTo)}`);
  return user;
}
