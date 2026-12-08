"use client";

/**
 * Live public view of a job: starts from the server's data and polls /api/trabajos/[token]
 * every 3 s. Every string arrives formatted by the server; this component never formats money
 * or dates itself.
 */
import { useEffect, useRef, useState } from "react";
import type { PublicJobView } from "@/lib/jobs/public";

const POLL_MS = 3000;

export function JobLive({ token, initial, qrDataUrl }: { token: string; initial: PublicJobView; qrDataUrl: string | null }) {
  const [view, setView] = useState(initial);
  const [stale, setStale] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const lastCount = useRef(initial.payments.length);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: AbortController | null = null;
    let stopped = false;

    async function poll() {
      if (stopped || inFlight) return;
      if (document.visibilityState === "hidden") {
        schedule();
        return;
      }
      inFlight = new AbortController();
      try {
        const res = await fetch(`/api/trabajos/${encodeURIComponent(token)}`, { cache: "no-store", signal: inFlight.signal });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as PublicJobView;
        if (next.payments.length > lastCount.current && next.payments[0]) {
          setFlash(`¡Llegó un pago de ${next.payments[0].amount}!`);
          setTimeout(() => setFlash(null), 5000);
        }
        lastCount.current = next.payments.length;
        setView(next);
        setStale(false);
      } catch (err) {
        if ((err as Error).name !== "AbortError") setStale(true); // keep the last good numbers
      } finally {
        inFlight = null;
        schedule();
      }
    }

    function schedule() {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(poll, POLL_MS);
    }

    function onVisible() {
      if (document.visibilityState === "visible") {
        clearTimeout(timer);
        void poll();
      }
    }

    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      inFlight?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token]);

  const open = view.status === "AWAITING_DEPOSIT" || view.status === "ACTIVE";
  const paidOff = view.status === "PAID_OFF";

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-live="polite"
        className={`rounded-2xl p-5 text-white shadow-sm ${paidOff ? "bg-emerald-600" : view.overdue ? "bg-rose-700" : "bg-neutral-900"}`}
      >
        <div className="flex items-center justify-between text-sm">
          <span className="opacity-80">{paidOff ? "Pagado por completo" : "Falta por pagar"}</span>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold">
            {view.overdue ? "Vencido" : view.statusLabel}
          </span>
        </div>
        <p className="mt-1 text-5xl font-bold tracking-tight tabular-nums">{paidOff ? view.total : view.balance}</p>
        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuenow={view.progressPct} aria-valuemin={0} aria-valuemax={100} aria-label="Avance del pago">
          <div className="h-full rounded-full bg-white transition-all duration-700" style={{ width: `${view.progressPct}%` }} />
        </div>
        <p className="mt-2 text-sm">
          Llevas <strong className="tabular-nums">{view.paid}</strong> de <span className="tabular-nums">{view.total}</span>
        </p>
        {view.depositMissing && (
          <p className="mt-3 rounded-lg bg-white/10 px-3 py-2 text-sm">
            Para apartar faltan <strong>{view.depositMissing}</strong> del anticipo de {view.deposit}.
          </p>
        )}
        {view.dueOn && !paidOff && <p className="mt-2 text-xs opacity-80">Entrega: {view.dueOn}</p>}
        {view.credit && <p className="mt-2 text-xs opacity-90">Saldo a tu favor: {view.credit}</p>}
      </section>

      {flash && (
        <p role="status" className="rounded-lg bg-emerald-100 px-4 py-2 text-center text-sm font-semibold text-emerald-900">
          {flash}
        </p>
      )}

      {open && (
        <section className="flex flex-col items-center gap-3 rounded-2xl border border-neutral-200 p-5 dark:border-neutral-800">
          <h2 className="text-lg font-semibold">Paga con CoDi</h2>
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- data: URL from pey, nothing to optimize
            <img src={qrDataUrl} alt="Código QR CoDi para pagar este trabajo" className="aspect-square w-full max-w-72 rounded-lg bg-white p-2" />
          ) : (
            <p className="text-sm opacity-70">El código QR no está disponible por ahora.</p>
          )}
          <p className="text-center text-sm opacity-80">
            Escanéalo con la app de tu banco y escribe cuánto quieres abonar. El saldo se actualiza aquí solo.
          </p>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Pagos</h2>
        {view.payments.length === 0 ? (
          <p className="text-sm opacity-70">Todavía no hay pagos.</p>
        ) : (
          <ul className="divide-y divide-neutral-200 rounded-2xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
            {view.payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span>
                  <span className="block font-medium">{p.label}</span>
                  <span className="block text-xs opacity-60">{p.paidAt}</span>
                </span>
                <span className="font-semibold tabular-nums">{p.amount}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs opacity-60">
          {stale ? "Sin conexión por ahora; reintentando…" : `Se actualiza cada 3 segundos · ${view.updatedAt}`}
        </p>
      </section>
    </div>
  );
}
