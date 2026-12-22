"use client";
// Invitații ședinței: oameni fără cont care văd doar traducerea live, fiecare în limba aleasă de el.
// Gazda deschide linkul de aici și îl dă celor invitați (chatul ședinței, email, un mesaj). Cine îl are
// intră cu un nume (opțional) și își alege limba; ce aleg ei nu schimbă ce vede gazda și invers.
// Linkul ține cât ține ședința: „Link nou” îi scoate pe cei intrați cu cel vechi, „Oprește” îl închide,
// iar la încheiere dispare. Despre invitați nu se păstrează nimic după ședință.
import { useState } from "react";
import { api } from "@/lib/asistent/api";
import type { FluxInvitati } from "@/lib/asistent/invitati";
import { NUME_LIMBA, type Invitat, type LinkInvitati, type StareInvitati } from "@/lib/asistent/tipuri";
import { Buton, Eticheta, Mesaj } from "./ui";

// Soniox, live cu traducere: fiecare limbă în plus față de a gazdei e un flux separat
const PRET_FLUX_ORA = 0.18;

/** Adresa pe care o primesc invitații. Ședința și codul stau după „#”: nu pleacă la server cu pagina. */
export function adresaLink(sid: string, link: LinkInvitati): string {
  const origine = typeof window === "undefined" ? "" : window.location.origin;
  return `${origine}/live#s=${encodeURIComponent(sid)}&c=${encodeURIComponent(link.cod)}`;
}

export default function PanouInvitati({
  sid,
  link,
  invitati,
  fluxuri,
  onSchimbat,
  onInchide,
}: {
  sid: string;
  link: LinkInvitati | null;
  invitati: Invitat[];
  fluxuri: FluxInvitati[];
  onSchimbat: (stare: Partial<StareInvitati>) => void;
  onInchide: () => void;
}) {
  const [eroare, setEroare] = useState("");
  const [lucreaza, setLucreaza] = useState(false);
  const [copiat, setCopiat] = useState(false);
  const [confirma, setConfirma] = useState<"" | "nou" | "opreste">("");
  const [scos, setScos] = useState("");
  const adresa = link ? adresaLink(sid, link) : "";
  const proprii = fluxuri.filter((f) => f.sursa === "propriu");

  async function ruleaza(lucrare: () => Promise<Partial<StareInvitati>>, mesajEroare: string) {
    setLucreaza(true);
    setEroare("");
    try {
      onSchimbat(await lucrare());
      setConfirma("");
    } catch (err) {
      setEroare(err instanceof Error ? err.message : mesajEroare);
    } finally {
      setLucreaza(false);
    }
  }

  const deschide = () => {
    setScos("");
    return ruleaza(() => api.deschideLink(sid), "Linkul nu s-a putut deschide.");
  };
  const opreste = () => {
    setScos("");
    return ruleaza(() => api.opresteLink(sid), "Linkul nu s-a putut opri.");
  };
  const scoate = (i: Invitat) => {
    setScos(i.nume);
    return ruleaza(() => api.scoateInvitat(sid, i.id), "Invitatul nu s-a putut scoate.");
  };

  return (
    <div className="absolute right-0 top-full mt-2 z-30 w-[460px] max-w-[92vw] bg-white border border-[#e2e5f0] rounded-xl shadow-lg p-4 flex flex-col gap-3 text-left">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#18257f]">Invitați · doar traducerea live</h3>
          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
            Cine are linkul intră fără cont, își scrie numele și își alege limba (Türkçe, English, Română). Nu vede
            asistentul, agenda sau minuta. Linkul ține cât ține ședința; după încheiere nu mai deschide nimic.
          </p>
        </div>
        <button type="button" onClick={onInchide} className="text-slate-400 hover:text-slate-700 text-sm" aria-label="Închide">
          ✕
        </button>
      </div>

      {!link ? (
        <div className="flex items-center gap-3">
          <Buton tip="primar" disabled={lucreaza} onClick={() => void deschide()}>
            Deschide linkul pentru invitați
          </Buton>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600">Linkul invitaților (de pus în chatul ședinței)</span>
          <div className="flex gap-2">
            <input
              readOnly
              value={adresa}
              aria-label="Linkul invitaților"
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2 py-1 text-[11px] text-slate-600 bg-slate-50"
            />
            <Buton
              mic
              tip="tertiar"
              onClick={() => {
                void navigator.clipboard?.writeText(adresa).then(() => {
                  setCopiat(true);
                  setTimeout(() => setCopiat(false), 1500);
                });
              }}
            >
              {copiat ? "✓ Copiat" : "Copiază"}
            </Buton>
          </div>
          {confirma ? (
            <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
              <span className="text-[11px] text-amber-800 flex-1 min-w-[180px]">
                {confirma === "nou"
                  ? "Cei intrați cu linkul de acum ies din ședință; trimite-le linkul nou celor care rămân."
                  : "Invitații nu mai văd traducerea, iar linkul nu mai deschide nimic."}
              </span>
              <Buton mic tip="pericol" disabled={lucreaza} onClick={() => void (confirma === "nou" ? deschide() : opreste())}>
                {confirma === "nou" ? "Da, link nou" : "Da, oprește"}
              </Buton>
              <Buton mic tip="fantoma" onClick={() => setConfirma("")}>
                Renunță
              </Buton>
            </div>
          ) : (
            <div className="flex gap-2">
              <Buton mic tip="secundar" disabled={lucreaza} onClick={() => setConfirma("nou")} titlu="Linkul de acum nu mai e valabil">
                Link nou
              </Buton>
              <Buton mic tip="pericol" disabled={lucreaza} onClick={() => setConfirma("opreste")}>
                Oprește linkul
              </Buton>
            </div>
          )}
        </div>
      )}
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      {scos && !eroare && (
        <Mesaj ton="atentie">
          {scos} a ieșit din ședință. Dacă intră din nou cu același link, dă „Link nou” și trimite-l doar celorlalți.
        </Mesaj>
      )}

      {link &&
        (invitati.length > 0 ? (
          <ul className="flex flex-col divide-y divide-slate-100 border border-slate-100 rounded-lg max-h-56 overflow-y-auto">
            {invitati.map((i) => (
              <li key={i.id} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                <span className={`w-2 h-2 rounded-full shrink-0 ${i.conectat ? "bg-green-500" : "bg-slate-300"}`} />
                <span className="min-w-0 flex-1 truncate text-slate-700">{i.nume}</span>
                {!i.conectat ? (
                  <span className="text-[10.5px] text-slate-400">deconectat</span>
                ) : i.limba ? (
                  <Eticheta ton="verde">{NUME_LIMBA[i.limba] ?? i.limba}</Eticheta>
                ) : (
                  <span className="text-[10.5px] text-slate-400">își alege limba</span>
                )}
                <Buton mic tip="fantoma" disabled={lucreaza} onClick={() => void scoate(i)}>
                  Scoate
                </Buton>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">Niciun invitat încă. Lista se actualizează singură cât transmiți.</p>
        ))}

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
          "Nicio limbă cerută acum de invitați: niciun cost în plus. O limbă diferită de a ta costă 0,18 $/oră cât o urmărește cineva."
        )}
      </div>
    </div>
  );
}
