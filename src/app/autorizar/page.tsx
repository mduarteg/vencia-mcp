import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { buttonPrimary, buttonSecondary, Notice, Shell } from "@/components/shell";
import { USER_LABELS } from "@/lib/auth/users";
import { requireUser } from "@/lib/auth/web";
import { getDb } from "@/lib/db";
import { readAuthorizeParams, toAuthorizeSearchParams, validateAuthorizeRequest } from "@/lib/oauth/authorize";
import { decideAuthorization } from "./actions";

export const metadata: Metadata = { title: "Conectar asistente · VencIA", robots: { index: false } };

export default function AuthorizePage({ searchParams }: PageProps<"/autorizar">) {
  return (
    <Shell title="Conectar asistente">
      <Suspense fallback={<p className="text-sm opacity-60">Cargando…</p>}>
        <Consent searchParams={searchParams} />
      </Suspense>
    </Shell>
  );
}

async function Consent({ searchParams }: { searchParams: PageProps<"/autorizar">["searchParams"] }) {
  const params = readAuthorizeParams(await searchParams);
  const validation = await validateAuthorizeRequest(getDb(), params);
  if (validation.kind === "redirect") redirect(validation.redirectTo);
  if (validation.kind !== "ok") {
    return (
      <Notice tone="error">
        La solicitud de conexión no es válida o el asistente no está registrado. Vuelve a agregar el conector desde tu
        asistente.
      </Notice>
    );
  }
  const query = toAuthorizeSearchParams(params);
  const user = await requireUser(`/autorizar?${query}`);
  const { client } = validation.request;

  return (
    <form action={decideAuthorization} className="flex flex-col gap-4">
      {[...query].map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <p>
        <strong>{client.name}</strong> quiere conectarse a VencIA como <strong>{USER_LABELS[user]}</strong>.
      </p>
      <Notice>
        Podrá consultar tus trabajos, quién te debe y el cierre del día, y <strong>proponer</strong> trabajos y cobros. Nada
        se crea ni se cobra hasta que tú lo apruebes en VencIA.
      </Notice>
      <button type="submit" name="decision" value="allow" className={buttonPrimary}>
        Permitir
      </button>
      <button type="submit" name="decision" value="deny" className={buttonSecondary}>
        Cancelar
      </button>
      <a href="/salir" className="text-center text-xs underline opacity-60">
        No soy {USER_LABELS[user]}: cambiar de cuenta
      </a>
    </form>
  );
}
