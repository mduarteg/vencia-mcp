/**
 * Creates the fixed demo job shown on / ("Paletería La Demo — apartado de evento", $1,000) and
 * prints its public token for DEMO_JOB_TOKEN. Its QR expires in 7 days (there is no endpoint to
 * cancel a QR), so run it again before it lapses: a new day gives a new job, token and QR.
 *
 * Calls pey for real (POST /codi/qr; no money moves) and writes to DATABASE_URL.
 * Usage: pnpm demo:create (local), or `node dist/demo-job.mjs` inside the production container.
 */
import { getDb } from "@/lib/db";
import { createJob } from "@/lib/jobs/service";
import { peyFromEnv } from "@/lib/pey/client";

export const DEMO_QR_EXPIRATION_S = 7 * 24 * 3600;

async function main(): Promise<number> {
  if (!process.env.PEY_API_KEY || !process.env.DATABASE_URL) {
    console.error("PEY_API_KEY and DATABASE_URL must be set.");
    return 2;
  }
  const { job, created } = await createJob(
    { db: getDb(), pey: peyFromEnv(), actor: "owner" },
    {
      clientName: "Cliente demo",
      description: "Paletería La Demo — apartado de evento",
      totalCents: 100_000,
      depositCents: 30_000,
      dueOn: "2026-12-12",
      qrExpirationSeconds: DEMO_QR_EXPIRATION_S,
    },
  );
  console.log(`${created ? "Created" : "Already existed"}: job ${job.id}`);
  console.log(`DEMO_JOB_TOKEN=${job.publicToken}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
