/**
 * T04 probe: real-money checks that decide how payments are matched to jobs.
 *
 *   pnpm pey:probe qr            creates a reusable free-amount QR (amount 0, expiration 0)
 *   pnpm pey:probe push <phone>  sends one $0.01 push (expiration 3600). The phone is never stored.
 *   pnpm pey:probe check         asks pey for the QR's payments and each transaction, and compares ids
 *
 * Money goes to PEY_TEST_BANK_ACCOUNT_ID (pey docs test account) unless PROBE_USE_KEY_ACCOUNT=1,
 * which uses the CoDi account linked to the API key. State (ids only) lives in docs/privado/,
 * which is gitignored. Payer data returned by pey is never printed.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomInt } from "node:crypto";
import { join } from "node:path";
import { peyFromEnv, type PeyTransaction } from "../src/lib/pey/client";

const STATE_DIR = join(process.cwd(), "docs", "privado");
const STATE_FILE = join(STATE_DIR, "t04-probe.json");
const QR_PNG = join(STATE_DIR, "t04-qr.png");

/** Numeric value on purpose: T05 will send the job id as a number. The string pair checks string round trips. */
const PROBE_JOB_ID = 999001;

interface ProbeState {
  bankAccountId: string | null;
  qr?: { id: string; numRef: string; qrString: string; createdAt: string };
  pushes: Array<{ transactionId: string; codiId: string; sentAt: string }>;
}

function loadState(): ProbeState {
  if (!existsSync(STATE_FILE)) return { bankAccountId: null, pushes: [] };
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as ProbeState;
}

function saveState(state: ProbeState): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function receivingAccount(): string | undefined {
  if (process.env.PROBE_USE_KEY_ACCOUNT === "1") return undefined;
  const id = process.env.PEY_TEST_BANK_ACCOUNT_ID;
  if (!id) throw new Error("PEY_TEST_BANK_ACCOUNT_ID is not set (or set PROBE_USE_KEY_ACCOUNT=1)");
  return id;
}

const client = () => peyFromEnv({ bankAccountId: undefined });

async function createQr(): Promise<void> {
  const state = loadState();
  if (state.qr && !process.argv.includes("--force")) {
    console.log(`A probe QR already exists (${state.qr.id}). Reuse it, or pass --force to create another.`);
    return;
  }
  const bankAccountId = receivingAccount();
  const numRef = String(randomInt(1_000_000, 10_000_000));
  const res = await client().createQr({
    amountCents: 0,
    expirationSeconds: 0,
    concept: "VencIA prueba T04",
    numRef,
    generateImage: true,
    metadata: { job_id: PROBE_JOB_ID, probe: "t04" },
    bankAccountId,
  });
  state.bankAccountId = bankAccountId ?? null;
  state.qr = { id: res.id, numRef, qrString: res.qrString, createdAt: new Date().toISOString() };
  saveState(state);
  if (res.qrImage) writeFileSync(QR_PNG, Buffer.from(res.qrImage.replace(/^data:image\/png;base64,/, ""), "base64"));
  console.log(`QR id: ${res.id}`);
  console.log(`numRef: ${numRef}`);
  console.log(`receiving account: ${bankAccountId ? "PEY_TEST_BANK_ACCOUNT_ID" : "account linked to the API key"}`);
  console.log(res.qrImage ? `PNG: ${QR_PNG}` : "no qrImage in the response");
  console.log("Pay $0.01 twice with your bank app, then run: pnpm pey:probe check");
}

async function sendPush(phone: string | undefined): Promise<void> {
  if (!phone || !/^[0-9]{10}$/.test(phone)) throw new Error("usage: pnpm pey:probe push <10-digit phone>");
  const state = loadState();
  if (state.pushes.length > 0 && !process.argv.includes("--again")) {
    console.log("A probe push was already sent. Pass --again to send another real charge request.");
    return;
  }
  const res = await client().sendPush({
    amountCents: 1,
    phone10: phone,
    expirationSeconds: 3600,
    concept: "VencIA prueba T04",
    metadata: { probe: "t04-push" },
    bankAccountId: receivingAccount(),
  });
  state.pushes.push({ transactionId: res.transactionId, codiId: res.codiId, sentAt: new Date().toISOString() });
  saveState(state);
  console.log(`push transactionId: ${res.transactionId}`);
  console.log(`codiId: ${res.codiId}`);
  console.log("Accept it on the phone (it expires in 1 h), then run: pnpm pey:probe check");
}

function externalMetadata(t: PeyTransaction): unknown {
  return (t.metadata as { externalMetadata?: unknown } | undefined)?.externalMetadata;
}

/** Only fields VencIA set or pey assigned; payer data in metadata stays out. */
function summarize(t: PeyTransaction, qrId: string | undefined) {
  return {
    id: t.id,
    status: t.status,
    amount: t.amount,
    paymentMethod: t.paymentMethod,
    payableType: t.payableType,
    payableId: t.payableId,
    payableIdMatchesQr: qrId ? t.payableId === qrId : undefined,
    datePaid: t.datePaid ? new Date(t.datePaid * 1000).toISOString() : undefined,
    externalMetadata: externalMetadata(t),
    metadataKeys: t.metadata ? Object.keys(t.metadata) : [],
    topLevelKeys: Object.keys(t),
  };
}

async function check(): Promise<void> {
  const state = loadState();
  const pey = client();
  if (state.qr) {
    console.log(`QR ${state.qr.id} (numRef ${state.qr.numRef})`);
    const items = await pey.listQrTransactions(state.qr.id);
    console.log(`GET /transaction/codi/qr/{id}: ${items.length} transaction(s)`);
    for (const item of items) {
      const full = await pey.getTransaction(item.id);
      console.log(JSON.stringify(summarize(full, state.qr.id), null, 2));
    }
  } else {
    console.log("No probe QR yet (pnpm pey:probe qr).");
  }
  for (const push of state.pushes) {
    const t = await pey.getTransaction(push.transactionId);
    console.log(`push ${push.transactionId}:`);
    console.log(JSON.stringify(summarize(t, undefined), null, 2));
  }
}

async function main(): Promise<void> {
  if (!process.env.PEY_API_KEY) throw new Error("PEY_API_KEY is not set (.env)");
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "qr") return createQr();
  if (cmd === "push") return sendPush(arg);
  if (cmd === "check") return check();
  throw new Error("usage: pnpm pey:probe qr | push <phone> | check");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
