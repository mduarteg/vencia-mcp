"use server";

import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth/web";
import { auditLog } from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { readAuthorizeParams, toAuthorizeSearchParams, validateAuthorizeRequest } from "@/lib/oauth/authorize";
import { buildRedirectError } from "@/lib/oauth/errors";
import { issueAuthorizationCode } from "@/lib/oauth/tokens";

/** Consent POST: a GET never mints a code (registration is open, so a link alone must not connect). */
export async function decideAuthorization(formData: FormData) {
  const search = new URLSearchParams();
  for (const [k, v] of formData) if (typeof v === "string" && !k.startsWith("$")) search.append(k, v);
  const params = readAuthorizeParams(search);
  const db = getDb();
  const validation = await validateAuthorizeRequest(db, params);
  if (validation.kind === "redirect") redirect(validation.redirectTo);
  if (validation.kind !== "ok") redirect(`/autorizar?${toAuthorizeSearchParams(params)}`);

  const user = await currentUser();
  if (!user) redirect(`/entrar?next=${encodeURIComponent(`/autorizar?${toAuthorizeSearchParams(params)}`)}`);

  const { request } = validation;
  const state = request.state ?? undefined;
  if (formData.get("decision") !== "allow") {
    await db.insert(auditLog).values({ actor: user, action: "oauth_authorize", payloadJson: { client: request.client.name }, result: "denied" });
    redirect(buildRedirectError(request.redirectUri, "access_denied", "The user denied the request", state));
  }
  const code = await issueAuthorizationCode(db, {
    clientId: request.client.clientId,
    user,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
  });
  await db.insert(auditLog).values({ actor: user, action: "oauth_authorize", payloadJson: { client: request.client.name }, result: "ok" });
  const url = new URL(request.redirectUri);
  url.searchParams.set("code", code);
  if (state) url.searchParams.set("state", state);
  redirect(url.toString());
}
