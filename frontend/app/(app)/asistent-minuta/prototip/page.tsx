"use client";
// Asistent Minută 1.0 (pre-alpha): prototipul aprobat pe 13.11 (mockup v6), păstrat neschimbat
// ca reper lângă versiunea funcțională 1.2. Datele din el sunt exemple; nu înregistrează nimic.
import Link from "next/link";

export default function PrototipAsistent() {
  return (
    <div className="p-6 flex flex-col gap-3 h-[calc(100vh-12px)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-[#eef0f8] rounded-lg flex items-center justify-center text-xl shrink-0">🧩</div>
          <div>
            <h2 className="font-bold text-[#1e3a5f] text-base">Asistent Minută 1.0 · pre-alpha</h2>
            <p className="text-xs text-slate-500">
              Prototipul aprobat pe 13.11 (mockup v6): ecranele, nu funcționalitatea. Datele sunt exemple.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <a href="/asistent-minuta/prototip-v1.0.html" target="_blank" rel="noreferrer" className="text-[#18257f] hover:underline">
            Deschide pe tot ecranul ↗
          </a>
          <Link href="/asistent-minuta" className="bg-[#18257f] hover:bg-[#131e66] text-white rounded-lg px-3 py-1.5 font-semibold">
            Asistent Minută 1.2 (alpha) →
          </Link>
        </div>
      </div>
      <iframe
        title="Asistent Minută 1.0 — prototip"
        src="/asistent-minuta/prototip-v1.0.html?embed=1"
        className="flex-1 w-full bg-white border border-[#e2e5f0] rounded-xl"
      />
    </div>
  );
}
