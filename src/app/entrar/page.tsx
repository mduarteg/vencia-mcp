import type { Metadata } from "next";
import { Suspense } from "react";
import { safeReturnPath } from "@/lib/auth/sessions";
import { buttonPrimary, Notice, Shell } from "@/components/shell";
import { login } from "./actions";

export const metadata: Metadata = { title: "Entrar · VencIA", robots: { index: false } };

export default function LoginPage({ searchParams }: PageProps<"/entrar">) {
  return (
    <Shell title="Entrar">
      <Suspense fallback={<p className="text-sm opacity-60">Cargando…</p>}>
        <LoginForm searchParams={searchParams} />
      </Suspense>
    </Shell>
  );
}

async function LoginForm({ searchParams }: { searchParams: PageProps<"/entrar">["searchParams"] }) {
  const sp = await searchParams;
  const next = safeReturnPath(typeof sp.next === "string" ? sp.next : undefined);
  return (
    <form action={login} className="flex flex-col gap-4">
      {sp.error === "limite" ? (
        <Notice tone="error">Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.</Notice>
      ) : sp.error ? (
        <Notice tone="error">Usuario o contraseña incorrectos.</Notice>
      ) : null}
      <p className="text-sm opacity-80">
        Entra como <strong>dueno</strong> (el negocio) o como <strong>jurado</strong> (usuario de prueba).
      </p>
      <input type="hidden" name="next" value={next} />
      <label className="flex flex-col gap-1 text-sm">
        Usuario
        <input
          name="usuario"
          required
          autoComplete="username"
          autoCapitalize="none"
          className="rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-base dark:border-neutral-700"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Contraseña
        <input
          name="contrasena"
          type="password"
          required
          autoComplete="current-password"
          className="rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-base dark:border-neutral-700"
        />
      </label>
      <button type="submit" className={buttonPrimary}>
        Entrar
      </button>
    </form>
  );
}
