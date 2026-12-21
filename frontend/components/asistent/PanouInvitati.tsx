"use client";
// Invitații ședinței: oameni care văd doar traducerea live, fiecare în limba aleasă de el, din contul
// lor (grupul „Invitați”, din pagina Utilizatori). Gazda îi adaugă și îi scoate de aici; ce aleg ei nu
// schimbă ce vede gazda și invers.
import { useEffect, useState } from "react";
import { api } from "@/lib/asistent/api";
import type { FluxInvitati } from "@/lib/asistent/invitati";
import { NUME_LIMBA, type Invitat } from "@/lib/asistent/tipuri";
import { Buton, Eticheta, Mesaj } from "./ui";

// Soniox, live cu traducere: fiecare limbă în plus față de a gazdei e un flux separat
const PRET_FLUX_ORA = 0.18;

export default function PanouInvitati({
  sid,
  invitati,
  fluxuri,
  onSchimbat,
  onInchide,
}: {
  sid: string;
  invitati: Invitat[];
  fluxuri: FluxInvitati[];
  onSchimbat: (lista: Invitat[]) => void;
  onInchide: () => void;
}) {
  const [email, setEmail] = useState("");
  const [eroare, setEroare] = useState("");
  const [lucreaza, setLucreaza] = useState(false);
  const [copiat, setCopiat] = useState(false);
  const link = typeof window === "undefined" ? "" : `${window.location.origin}/traducere-live?s=${sid}`;
  const proprii = fluxuri.filter((f) => f.sursa === "propriu");

  // la deschidere: lista cu accesul fiecăruia (grupul lui), pe care firul nu o aduce
  useEffect(() => {
    api
      .invitati(sid)
      .then((r) => onSchimbat(r.invitati))
      .catch(() => {});
  }, [sid, onSchimbat]);

  async function invita() {
    const e = email.trim();
    if (!e) return;
    setLucreaza(true);
    setEroare("");
    try {
      onSchimbat((await api.invita(sid, e)).invitati);
      setEmail("");
    } catch (err) {
      setEroare(err instanceof Error ? err.message : "Invitatul nu s-a putut adăuga.");
    } finally {
      setLucreaza(false);
    }
  }

  async function scoate(e: string) {
    setEroare("");
    try {
      onSchimbat((await api.scoateInvitat(sid, e)).invitati);
    } catch (err) {
      setEroare(err instanceof Error ? err.message : "Invitatul nu s-a putut scoate.");
    }
  }

  return (
    <div className="absolute right-0 top-full mt-2 z-30 w-[440px] max-w-[92vw] bg-white border border-[#e2e5f0] rounded-xl shadow-lg p-4 flex flex-col gap-3 text-left">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#18257f]">Invitați · doar traducerea live</h3>
          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
            Fiecare intră din contul lui și își alege limba; nu vede asistentul, agenda sau minuta. Contul trebuie să fie în
            grupul „Invitați” (pagina Utilizatori).
          </p>
        </div>
        <button type="button" onClick={onInchide} className="text-slate-400 hover:text-slate-700 text-sm" aria-label="Închide">
          ✕
        </button>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void invita();
        }}
      >
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="nume@firma.com"
          className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-[#18257f]"
        />
        <button
          type="submit"
          disabled={lucreaza || !email.trim()}
          className="bg-[#18257f] hover:bg-[#131e66] text-white px-3 py-1.5 text-xs rounded-lg font-semibold disabled:opacity-40"
        >
          Invită
        </button>
      </form>
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}

      {invitati.length > 0 ? (
        <ul className="flex flex-col divide-y divide-slate-100 border border-slate-100 rounded-lg">
          {invitati.map((i) => (
            <li key={i.email} className="flex items-center gap-2 px-2 py-1.5 text-xs">
              <span className={`w-2 h-2 rounded-full shrink-0 ${i.conectat ? "bg-green-500" : "bg-slate-300"}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-slate-700">{i.email}</span>
                {i.are_acces === false && (
                  <span className="block text-[10.5px] text-amber-700">
                    Nu are acces la „Traducere live”: mută-l în grupul „Invitați” sau adaugă modulul grupului lui (pagina
                    Utilizatori).
                  </span>
                )}
              </span>
              {i.conectat ? (
                <Eticheta ton="verde">{NUME_LIMBA[i.limba] ?? i.limba}</Eticheta>
              ) : (
                <span className="text-[10.5px] text-slate-400">neconectat</span>
              )}
              <Buton mic tip="fantoma" onClick={() => void scoate(i.email)}>
                Scoate
              </Buton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-500">Niciun invitat încă.</p>
      )}

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-semibold text-slate-600">Linkul pentru invitați (de pus în chatul ședinței)</span>
        <div className="flex gap-2">
          <input readOnly value={link} className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2 py-1 text-[11px] text-slate-600 bg-slate-50" />
          <Buton
            mic
            tip="tertiar"
            onClick={() => {
              void navigator.clipboard?.writeText(link).then(() => {
                setCopiat(true);
                setTimeout(() => setCopiat(false), 1500);
              });
            }}
          >
            {copiat ? "✓ Copiat" : "Copiază"}
          </Buton>
        </div>
      </div>

      <div className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-100 pt-2">
        {fluxuri.length ? (
          <>
            Se traduce acum pentru invitați în:{" "}
            {fluxuri.map((f, i) => (
              <span key={f.limba}>
                {i > 0 && ", "}
                <b className="text-slate-700">{NUME_LIMBA[f.limba] ?? f.limba}</b>{" "}
                {f.sursa === "principal" ? "(din fluxul tău)" : f.stare === "live" ? "(flux separat)" : `(flux separat: ${f.stare})`}
              </span>
            ))}
            .{" "}
            {proprii.length > 0 &&
              `Cost în plus la Soniox: ${proprii.length} × ${PRET_FLUX_ORA.toFixed(2)} $ = ${(proprii.length * PRET_FLUX_ORA).toFixed(2)} $/oră.`}
          </>
        ) : (
          "Nicio limbă cerută acum de invitați: niciun cost în plus."
        )}
      </div>
    </div>
  );
}
