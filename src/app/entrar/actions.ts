"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createWebSession, deleteWebSession, safeReturnPath, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth/sessions";
import { checkCredentials, LOGIN_NAMES } from "@/lib/auth/users";
import { auditLog } from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { clientIp, loginGuard } from "@/lib/rate-limit";

export async function login(formData: FormData) {
  const next = safeReturnPath(formData.get("next"));
  const name = String(formData.get("usuario") ?? "");
  const ip = clientIp(await headers());
  const account = LOGIN_NAMES[name.trim().toLowerCase()] ?? "unknown";
  const db = getDb();
  // Locked out: don't even check the password, so guessing gains nothing while locked.
  if (loginGuard.locked(ip, account)) {
    await db.insert(auditLog).values({ actor: "anonymous", action: "login", payloadJson: { name: name.slice(0, 40) }, result: "rate_limited" });
    redirect(`/entrar?error=limite&next=${encodeURIComponent(next)}`);
  }
  const user = checkCredentials(name, String(formData.get("contrasena") ?? ""));
  if (!user) {
    loginGuard.fail(ip, account);
    await db.insert(auditLog).values({ actor: "anonymous", action: "login", payloadJson: { name: name.slice(0, 40) }, result: "denied" });
    redirect(`/entrar?error=1&next=${encodeURIComponent(next)}`);
  }
  const token = await createWebSession(db, user);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_S,
  });
  await db.insert(auditLog).values({ actor: user, action: "login", payloadJson: null, result: "ok" });
  redirect(next);
}

export async function logout() {
  const store = await cookies();
  await deleteWebSession(getDb(), store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  redirect("/entrar");
}
