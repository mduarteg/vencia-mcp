import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { JobLive } from "@/components/job-live";
import { getDb } from "@/lib/db";
import { getPublicJob } from "@/lib/jobs/public";

// The token is the only key to this page: keep it out of search engines and referrers.
export const metadata: Metadata = {
  title: "Tu trabajo · VencIA",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PublicJobPage({ params }: PageProps<"/t/[token]">) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 p-5">
      <header className="flex items-baseline justify-between">
        <span className="text-lg font-bold">VencIA</span>
        <span className="text-xs opacity-60">Cuánto llevas y cuánto falta</span>
      </header>
      <Suspense fallback={<p className="text-sm opacity-60">Cargando…</p>}>
        <Job params={params} />
      </Suspense>
      <footer className="mt-auto pt-4 text-center text-xs opacity-60">
        Pagos con CoDi a través de pey. Esta página no muestra datos bancarios.
      </footer>
    </main>
  );
}

async function Job({ params }: { params: PageProps<"/t/[token]">["params"] }) {
  const { token } = await params;
  const job = await getPublicJob(getDb(), token);
  if (!job) notFound();
  return (
    <>
      <h1 className="text-2xl font-semibold leading-tight">{job.view.description}</h1>
      <JobLive token={token} initial={job.view} qrDataUrl={job.qrDataUrl} />
    </>
  );
}
