"use server";

import { redirect } from "next/navigation";
import { ApprovalError, approveApproval, rejectApproval } from "@/lib/approvals/service";
import { requireUser } from "@/lib/auth/web";
import { judgePhoneAllowlist } from "@/lib/config";
import { getDb } from "@/lib/db";
import { peyFromEnv, type PeyClient } from "@/lib/pey/client";

/** Built on first use, so a missing key fails inside the action and lands in result_json. */
const lazyPey: Pick<PeyClient, "createQr" | "sendPush"> = {
  createQr: (input) => peyFromEnv().createQr(input),
  sendPush: (input) => peyFromEnv().sendPush(input),
};

/**
 * Approve / reject. The code is the only input taken from the form: the session is re-read and
 * the proposal is reloaded from the database, so nothing the browser sends can change what runs.
 */
export async function decide(formData: FormData) {
  const code = String(formData.get("code") ?? "").slice(0, 64);
  const page = `/aprobar/${encodeURIComponent(code)}`;
  const user = await requireUser(page);
  const deps = { db: getDb(), judgePhoneAllowlist: judgePhoneAllowlist() };
  let notice: string | null = null;
  try {
    if (formData.get("decision") === "approve") {
      await approveApproval({ ...deps, pey: lazyPey }, code, user);
    } else {
      await rejectApproval(deps, code, user);
    }
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    notice = err.code;
  }
  redirect(notice ? `${page}?aviso=${notice}` : page);
}
