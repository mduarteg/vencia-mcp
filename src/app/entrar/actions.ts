"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createWebSession, deleteWebSession, safeReturnPath, SESSION_COOKIE, SESSION_TTL_S } from "@/lib/auth/sessions";
import { checkCredentials } from "@/lib/auth/users";
import { auditLog } from "@/lib/db/schema";
import { getDb } from "@/lib/db";

export async function login(formData: FormData) {
  const next = safeReturnPath(formData.get("next"));
  const name = String(formData.get("usuario") ?? "");
  const user = checkCredentials(name, String(formData.get("contrasena") ?? ""));
  const db = getDb();
  if (!user) {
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
