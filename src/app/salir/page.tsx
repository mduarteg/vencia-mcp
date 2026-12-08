import type { Metadata } from "next";
import { buttonSecondary, Shell } from "@/components/shell";
import { logout } from "../entrar/actions";

export const metadata: Metadata = { title: "Salir · VencIA", robots: { index: false } };

export default function LogoutPage() {
  return (
    <Shell title="Salir">
      <form action={logout}>
        <button type="submit" className={buttonSecondary}>
          Cerrar sesión
        </button>
      </form>
    </Shell>
  );
}
