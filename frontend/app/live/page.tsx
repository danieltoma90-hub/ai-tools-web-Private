import type { Metadata } from "next";
import TraducereInvitat from "@/components/asistent/TraducereInvitat";

// Pagina invitaților unei ședințe: se deschide cu linkul primit de la gazdă, fără cont (proxy.ts o lasă
// publică). Ședința și codul linkului stau după „#”, deci nu ajung la server odată cu pagina.
export const metadata: Metadata = {
  title: "Traducere live · Live translation · Canlı çeviri",
  robots: { index: false, follow: false },
};

export default function LivePage() {
  return <TraducereInvitat />;
}
