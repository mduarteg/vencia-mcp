import { connection } from "next/server";
import { Suspense } from "react";
import { JobLive } from "@/components/job-live";
import { getDb } from "@/lib/db";
import { getPublicJob } from "@/lib/jobs/public";

const STEPS = [
  {
    title: "Se lo pides a tu asistente",
    text: "«Apártale a Ana 200 paletas para el sábado, $1,000 con $300 de anticipo.» VencIA te devuelve una liga para aprobarlo.",
  },
  {
    title: "Tu cliente paga cuando quiera",
    text: "Cada trabajo tiene su QR CoDi de monto libre y su página: anticipo, abonos y saldo, al centavo y en vivo.",
  },
  {
    title: "Cobras el saldo al entregar",
    text: "Con tu aprobación, VencIA manda el cobro CoDi al celular del cliente. En la noche, el cierre cuadra contra pey.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 p-5">
      <header className="flex flex-col gap-2 pt-4">
        <span className="text-sm font-semibold uppercase tracking-wide opacity-60">VencIA</span>
        <h1 className="text-3xl font-bold leading-tight">Lo que te deben, al día.</h1>
        <p className="opacity-80">
          Para negocios que cobran anticipo, reciben abonos y cobran el saldo al entregar. Lo manejas desde el chat de tu
          asistente de IA y el dinero entra por CoDi.
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Pruébalo: trabajo demo</h2>
        <p className="text-sm opacity-80">
          Paga desde $0.01 con la app de tu banco y mira bajar el saldo aquí mismo en unos segundos.
        </p>
        <Suspense fallback={<p className="text-sm opacity-60">Cargando el trabajo demo…</p>}>
          <DemoJob />
        </Suspense>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Cómo funciona</h2>
        <ol className="flex flex-col gap-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-3 rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-sm font-bold text-white dark:bg-white dark:text-neutral-900">
                {i + 1}
              </span>
              <span>
                <span className="block font-semibold">{s.title}</span>
                <span className="block text-sm opacity-80">{s.text}</span>
              </span>
            </li>
          ))}
        </ol>
        <p className="text-sm opacity-80">
          La IA propone y tú apruebas: nada se crea ni se cobra sin que toques «Aprobar».
        </p>
      </section>

      <footer className="mt-auto pt-4 text-center text-xs opacity-60">
        Demo con datos ficticios. Pagos con CoDi a través de pey. Esta página no muestra datos bancarios.
      </footer>
    </main>
  );
}

function DemoUnavailable() {
  return (
    <p className="rounded-2xl border border-neutral-200 p-4 text-sm opacity-80 dark:border-neutral-800">
      El trabajo demo no está disponible en este momento. Vuelve a intentarlo en un rato.
    </p>
  );
}

/** The demo job is picked by its public token (DEMO_JOB_TOKEN), never by name: anyone could create a look-alike. */
async function DemoJob() {
  await connection();
  const token = process.env.DEMO_JOB_TOKEN?.trim();
  if (!token) return <DemoUnavailable />;
  let job;
  try {
    job = await getPublicJob(getDb(), token);
  } catch (err) {
    console.error(`demo job lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    return <DemoUnavailable />;
  }
  if (!job) return <DemoUnavailable />;
  return (
    <div className="flex flex-col gap-3">
      <p className="font-medium">{job.view.description}</p>
      <JobLive token={token} initial={job.view} qrDataUrl={job.qrDataUrl} />
    </div>
  );
}
