import type { ReactNode } from "react";

/** Narrow, mobile-first frame shared by the private pages. */
export function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 p-6">
      <header className="flex items-baseline justify-between">
        <span className="text-lg font-bold">VencIA</span>
        <span className="text-xs opacity-60">Lo que te deben, al día.</span>
      </header>
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "error" | "ok"; children: ReactNode }) {
  const styles = {
    info: "border-neutral-300 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900",
    error: "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100",
    ok: "border-green-300 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-100",
  }[tone];
  return <div className={`rounded-lg border p-4 text-sm ${styles}`}>{children}</div>;
}

export const buttonPrimary =
  "w-full rounded-lg bg-neutral-900 px-4 py-3 font-semibold text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900";
export const buttonSecondary =
  "w-full rounded-lg border border-neutral-300 px-4 py-3 font-semibold hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-900";
