import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-3 p-6">
      <span className="text-lg font-bold">VencIA</span>
      <h1 className="text-2xl font-semibold">No encontramos esta página</h1>
      <p className="opacity-80">
        Si te mandaron una liga de un trabajo, revisa que esté completa o pide que te la vuelvan a enviar.
      </p>
      <Link href="/" className="font-semibold underline">
        Ir al inicio
      </Link>
    </main>
  );
}
