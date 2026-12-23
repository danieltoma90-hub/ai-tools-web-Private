"use client";
// Asistentul, în ședință: corelările (cardurile), discuția scrisă, lista de vorbitori
// (cod → nume) și lista „Pentru minută”, cu momentele marcate.
import { useState } from "react";
import { descriereContext } from "@/lib/asistent/contextMinute";
import {
  culoareVorbitor,
  etichetaVorbitor,
  hms,
  type Card,
  type Discutie,
  type DocContext,
  type ItemMinuta,
  type Participant,
  type TipMinuta,
  type Vorbitor,
} from "@/lib/asistent/tipuri";
import { Buton, Eticheta, INPUT, Mesaj } from "./ui";

export type Fila = "corelari" | "discutie" | "vorbitori" | "minuta";

const TIP_MINUTA: Record<TipMinuta, string> = { decizie: "Decizie", actiune: "Acțiune", deschis: "Punct deschis", moment: "Moment marcat" };

const CULOARE_CARD: Record<string, string> = {
  cine_vorbeste: "border-l-[#7c3aed]",
  legatura_azi: "border-l-[#2563eb]",
  contradictie_minuta: "border-l-[#dc2626]",
  discutie_anterioara: "border-l-[#0891b2]",
  manual: "border-l-[#059669]",
  clarificare: "border-l-[#d97706]",
  minuta: "border-l-[#18257f]",
  sistem: "border-l-slate-400",
};

type Props = {
  fila: Fila;
  setFila: (f: Fila) => void;
  carduri: Card[];
  discutie: Discutie[];
  vorbitori: Vorbitor[];
  pentruMinuta: ItemMinuta[];
  participanti: Participant[];
  numeUtilizator: string;
  intrebariRapide: string[];
  manualeActive: boolean;
  /** Oprit = doar transcriere și traducere: asistentul nu analizează ședința. */
  asistentActiv: boolean;
  /** Minutele anterioare și documentele bifate la pregătire: asistentul le are în context. */
  documenteContext: DocContext[];
  scanare: { in_curs: boolean; eroare: string; n: number };
  evidentiat: string | null;
  onDuMa: (ms: number) => void;
  onCard: (c: Card, actiune: "ignorat" | "notat" | "folosit") => void;
  onIntreaba: (text: string, cuManual: boolean) => void;
  onNume: (cod: string, nume: string, cum: string) => void;
  onRespingeSugestia: (cod: string) => void;
  onUneste: (cod: string, cu: string | null) => void;
  onAsculta: (ms: number) => void;
  onMinutaAdauga: (tip: TipMinuta, text: string) => void;
  onMinutaModifica: (id: string, text: string, tip: TipMinuta) => void;
  onMinutaSterge: (id: string) => void;
};

export default function PanouAsistent(p: Props) {
  const vizibile = p.carduri.filter((c) => c.stare !== "ignorat");
  const file: [Fila, string, number][] = [
    ["corelari", "Corelări", vizibile.length],
    ["discutie", "Discuție", p.discutie.length],
    ["vorbitori", "Vorbitori", p.vorbitori.length],
    ["minuta", "Pentru minută", p.pentruMinuta.length],
  ];
  return (
    <div className="bg-white border border-[#e2e5f0] rounded-xl flex flex-col min-h-0 h-full">
      <div className="flex border-b border-slate-100">
        {file.map(([f, nume, n]) => (
          <button
            key={f}
            type="button"
            onClick={() => p.setFila(f)}
            className={`flex-1 px-2 py-2 text-[11.5px] font-semibold border-b-2 ${
              p.fila === f ? "border-[#18257f] text-[#18257f]" : "border-transparent text-slate-500 hover:text-[#18257f]"
            }`}
          >
            {nume} {n > 0 && <span className="text-[10px] font-normal text-slate-400">{n}</span>}
          </button>
        ))}
      </div>
      <div className="overflow-auto flex-1 p-3 flex flex-col gap-2">
        {p.fila === "corelari" && <Corelari {...p} carduri={vizibile} />}
        {p.fila === "discutie" && <DiscutieFila {...p} />}
        {p.fila === "vorbitori" && (
          <ListaVorbitori
            vorbitori={p.vorbitori}
            participanti={p.participanti}
            numeUtilizator={p.numeUtilizator}
            evidentiat={p.evidentiat}
            onNume={p.onNume}
            onRespingeSugestia={p.onRespingeSugestia}
            onUneste={p.onUneste}
            onAsculta={p.onAsculta}
          />
        )}
        {p.fila === "minuta" && <PentruMinuta {...p} />}
      </div>
    </div>
  );
}

function Corelari({ carduri, scanare, asistentActiv, documenteContext, onDuMa, onCard, onNume }: Props) {
  const [copiat, setCopiat] = useState("");
  const inContext = descriereContext(documenteContext);
  return (
    <>
      {!asistentActiv && (
        <Mesaj>
          Asistentul e oprit: ședința merge doar cu transcrierea și traducerea, fără cost Claude. Îl pornești din antet
          („🤖 Asistent oprit”).
        </Mesaj>
      )}
      <div className="text-[10.5px] text-slate-400 flex flex-col gap-0.5">
        {scanare.in_curs ? <span>⏳ asistentul analizează ultimele minute…</span> : <span>Analizează la ~90 s, când se vorbește. {scanare.n} analize.</span>}
        {inContext && <span>Leagă ce se spune și de contextul de la pregătire: {inContext}.</span>}
      </div>
      {scanare.eroare && <Mesaj ton="eroare">Corelările s-au oprit: {scanare.eroare}. Transcrierea continuă.</Mesaj>}
      {carduri.length === 0 && <p className="text-xs text-slate-400 py-4 text-center">Încă nimic. Puține și bune: cardurile apar doar când ajută.</p>}
      {[...carduri].reverse().map((c) => (
        <div key={c.id} className={`border border-slate-200 border-l-4 ${CULOARE_CARD[c.tip] ?? "border-l-slate-300"} rounded-lg p-2.5 text-xs flex flex-col gap-1.5 ${c.stare === "notat" || c.stare === "folosit" ? "opacity-60" : ""}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{c.eticheta}</span>
            <span className="text-[10px] text-slate-400 tabular-nums">{hms(c.creat_ms)}</span>
          </div>
          <p className="font-semibold text-[#1e3a5f]">{c.titlu}</p>
          <p className="text-slate-700 leading-relaxed">{c.text}</p>
          {c.trimiteri.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {c.trimiteri.map((t, i) =>
                t.tip === "ora" && t.ms !== null ? (
                  <button key={i} type="button" className="text-[10.5px] text-[#18257f] underline" onClick={() => onDuMa(t.ms as number)}>
                    ⏱ {hms(t.ms)} {t.eticheta && t.eticheta !== hms(t.ms) ? `· ${t.eticheta}` : ""}
                  </button>
                ) : (
                  <Eticheta key={i} ton="albastru">
                    {t.tip === "manual" ? "📖 " : "📄 "}
                    {t.eticheta}
                  </Eticheta>
                )
              )}
            </div>
          )}
          {c.intrebare && (
            <div className="bg-[#f7f8fc] rounded-md px-2 py-1.5 text-slate-700">
              <span className="text-[10px] text-slate-500 block">Întrebare propusă</span>
              {c.intrebare}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {c.tip === "cine_vorbeste" && c.cod && c.nume && (
              <Buton
                mic
                tip="primar"
                onClick={() => {
                  onNume(c.cod as string, c.nume as string, `s-a prezentat la ${hms(c.trimiteri[0]?.ms ?? c.creat_ms)}`);
                  onCard(c, "folosit");
                }}
              >
                Folosește numele
              </Buton>
            )}
            {c.trimiteri.find((t) => t.tip === "ora" && t.ms !== null) && (
              <Buton mic tip="tertiar" onClick={() => onDuMa(c.trimiteri.find((t) => t.tip === "ora")?.ms ?? 0)}>
                Du-mă la
              </Buton>
            )}
            {c.intrebare && (
              <Buton
                mic
                tip="tertiar"
                onClick={() => {
                  void navigator.clipboard?.writeText(c.intrebare);
                  setCopiat(c.id);
                  setTimeout(() => setCopiat(""), 1500);
                }}
              >
                {copiat === c.id ? "✓ Copiată" : "Copiază întrebarea"}
              </Buton>
            )}
            {c.tip !== "cine_vorbeste" && c.tip !== "sistem" && c.stare !== "notat" && (
              <Buton mic tip="tertiar" onClick={() => onCard(c, "notat")}>
                {c.minuta_tip === "decizie" ? "Notează decizia" : c.minuta_tip === "actiune" ? "Notează acțiunea" : "Punct deschis / Notează"}
              </Buton>
            )}
            <Buton mic tip="fantoma" onClick={() => onCard(c, "ignorat")}>
              Ignoră
            </Buton>
          </div>
        </div>
      ))}
    </>
  );
}

function DiscutieFila({ discutie, intrebariRapide, manualeActive, documenteContext, onIntreaba }: Props) {
  const [text, setText] = useState("");
  const [cuManual, setCuManual] = useState(false);
  const inContext = descriereContext(documenteContext);
  function trimite(t: string) {
    if (!t.trim()) return;
    onIntreaba(t.trim(), cuManual);
    setText("");
  }
  return (
    <>
      <p className="text-[10.5px] text-slate-400">
        {inContext ? `Caută în transcriere și în contextul de la pregătire: ${inContext}.` : "Caută în transcriere; la pregătire nu s-a bifat niciun document de context."}
      </p>
      <div className="flex flex-wrap gap-1">
        {intrebariRapide.map((q) => (
          <Buton key={q} mic tip="tertiar" onClick={() => trimite(q)}>
            {q}
          </Buton>
        ))}
      </div>
      <div className="flex flex-col gap-2">
        {discutie.map((d) => (
          <div key={d.id} className="text-xs flex flex-col gap-1">
            <p className="self-end bg-[#18257f] text-white rounded-lg px-2.5 py-1.5 max-w-[90%]">
              {d.cu_manual && "📖 "}
              {d.intrebare}
            </p>
            <div className={`rounded-lg px-2.5 py-1.5 max-w-[95%] whitespace-pre-wrap leading-relaxed ${d.stare === "eroare" ? "bg-red-50 text-red-700" : "bg-[#f7f8fc] text-slate-700"}`}>
              {d.stare === "in_curs" ? (inContext ? "⏳ caut în transcriere și în context…" : "⏳ mă uit în transcriere…") : d.raspuns}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-auto flex flex-col gap-1.5 pt-2 border-t border-slate-100">
        <textarea
          rows={2}
          className={`${INPUT} w-full`}
          placeholder="Întreabă asistentul (Enter trimite)…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              trimite(text);
            }
          }}
        />
        <div className="flex items-center justify-between">
          <label className={`text-[11px] flex items-center gap-1 ${manualeActive ? "" : "opacity-40"}`}>
            <input type="checkbox" checked={cuManual} disabled={!manualeActive} onChange={(e) => setCuManual(e.target.checked)} />
            📖 răspunde din manualele Charisma
          </label>
          <Buton mic tip="primar" onClick={() => trimite(text)}>
            Trimite
          </Buton>
        </div>
      </div>
    </>
  );
}

export function ListaVorbitori({
  vorbitori,
  participanti,
  numeUtilizator,
  evidentiat,
  onNume,
  onRespingeSugestia,
  onUneste,
  onAsculta,
}: {
  vorbitori: Vorbitor[];
  participanti: Participant[];
  numeUtilizator: string;
  evidentiat: string | null;
  onNume: (cod: string, nume: string, cum: string) => void;
  onRespingeSugestia: (cod: string) => void;
  onUneste: (cod: string, cu: string | null) => void;
  onAsculta: (ms: number) => void;
}) {
  const [editare, setEditare] = useState<Record<string, string>>({});
  if (!vorbitori.length) return <p className="text-xs text-slate-400 py-4 text-center">Vorbitorii apar aici pe măsură ce vorbesc: Vorbitor 1, 2, 3…</p>;
  return (
    <div className="flex flex-col gap-1.5">
      <datalist id="asistent-participanti">
        {participanti.map((x) => (
          <option key={x.nume} value={x.nume}>
            {x.org}
          </option>
        ))}
      </datalist>
      <p className="text-[10.5px] text-slate-500">Nu se ghicesc nume: doar din prezentarea omului sau puse de tine. Numele trec peste tot — transcriere, corelări, minută.</p>
      {vorbitori.map((v) => {
        const valoare = editare[v.cod] ?? v.nume;
        const salveaza = () => {
          if (valoare !== v.nume) onNume(v.cod, valoare.trim(), valoare.trim() ? "numit de tine" : "");
          setEditare((e) => {
            const rest = { ...e };
            delete rest[v.cod];
            return rest;
          });
        };
        return (
          <div
            key={v.cod}
            id={`vorbitor-${v.cod}`}
            className={`border rounded-lg p-2 text-xs flex flex-col gap-1.5 ${evidentiat === v.cod ? "border-amber-300 bg-amber-50/40" : "border-slate-200"}`}
          >
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: culoareVorbitor(v.cod) }} />
              <span className="font-bold w-7" style={{ color: culoareVorbitor(v.cod) }}>
                {v.cod}
              </span>
              <input
                list="asistent-participanti"
                className={`${INPUT} flex-1 ${v.nume ? "" : "border-amber-300"}`}
                placeholder={etichetaVorbitor(v.cod)}
                value={valoare}
                onChange={(e) => setEditare({ ...editare, [v.cod]: e.target.value })}
                onBlur={salveaza}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
              <Buton mic tip="tertiar" onClick={() => onNume(v.cod, numeUtilizator, "tu („Sunt eu”)")} titlu="Pune numele tău">
                Sunt eu
              </Buton>
              <Buton mic tip="tertiar" onClick={() => onAsculta(v.prima_ms)} titlu="Redă câteva secunde din vocea lui">
                ▶ Ascultă
              </Buton>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-500 pl-9">
              <span>{v.sursa === "microfon" ? "🎙️ microfon (în sală)" : v.sursa === "online" ? "💻 online" : "sursă necunoscută"}</span>
              <span>{v.n} intervenții</span>
              <span>prima la {hms(v.prima_ms)}</span>
              {v.cum && <span className="text-slate-400">· {v.cum}</span>}
            </div>
            {v.sugestie && !v.nume && (
              <div className="pl-9 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-600">
                  S-a prezentat la {hms(v.sugestie.ms)}: <i>„{v.sugestie.citat}”</i>
                </span>
                <Buton mic tip="primar" onClick={() => onNume(v.cod, v.sugestie?.nume ?? "", `s-a prezentat la ${hms(v.sugestie?.ms ?? 0)}`)}>
                  Folosește „{v.sugestie.nume}”
                </Buton>
                <Buton mic tip="fantoma" onClick={() => onRespingeSugestia(v.cod)}>
                  Nu
                </Buton>
              </div>
            )}
            <div className="pl-9 flex items-center gap-1.5 text-[11px]">
              {v.unit_cu ? (
                <>
                  <span>
                    Unit cu {v.unit_cu}
                    {v.unit_auto && <span className="text-slate-500"> · recunoscut după voce</span>}.
                  </span>
                  <Buton mic tip="fantoma" onClick={() => onUneste(v.cod, null)}>
                    Separă
                  </Buton>
                </>
              ) : (
                <>
                  <span className="text-slate-500">E aceeași persoană cu</span>
                  <select className={`${INPUT} py-0.5`} value="" onChange={(e) => e.target.value && onUneste(v.cod, e.target.value)}>
                    <option value="">—</option>
                    {vorbitori
                      .filter((x) => x.cod !== v.cod && !x.unit_cu)
                      .map((x) => (
                        <option key={x.cod} value={x.cod}>
                          Unește cu {x.cod}
                          {x.nume ? ` (${x.nume})` : ""}
                        </option>
                      ))}
                  </select>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PentruMinuta({ pentruMinuta, onMinutaAdauga, onMinutaModifica, onMinutaSterge, onDuMa }: Props) {
  const [tip, setTip] = useState<TipMinuta>("decizie");
  const [text, setText] = useState("");
  const ordonate = [...pentruMinuta].sort((a, b) => a.ms - b.ms);
  return (
    <>
      <p className="text-[10.5px] text-slate-500">Deciziile, acțiunile, punctele deschise și momentele marcate intră în minută la locul lor, cu ora din înregistrare.</p>
      {ordonate.map((it) => (
        <div key={it.id} className="border border-slate-200 rounded-lg p-2 text-xs flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <select className={`${INPUT} py-0.5`} value={it.tip} onChange={(e) => onMinutaModifica(it.id, it.text, e.target.value as TipMinuta)}>
              {(Object.keys(TIP_MINUTA) as TipMinuta[]).map((t) => (
                <option key={t} value={t}>
                  {TIP_MINUTA[t]}
                </option>
              ))}
            </select>
            <button type="button" className="text-[10.5px] text-[#18257f] underline tabular-nums" onClick={() => onDuMa(it.ms)}>
              {hms(it.ms)}
            </button>
            <button type="button" className="ml-auto text-slate-400 hover:text-red-600" onClick={() => onMinutaSterge(it.id)}>
              ✕
            </button>
          </div>
          <textarea
            rows={2}
            className={`${INPUT} w-full`}
            defaultValue={it.text}
            onBlur={(e) => e.target.value !== it.text && onMinutaModifica(it.id, e.target.value, it.tip)}
          />
        </div>
      ))}
      <div className="mt-auto flex flex-col gap-1.5 pt-2 border-t border-slate-100">
        <div className="flex gap-1.5">
          <select className={INPUT} value={tip} onChange={(e) => setTip(e.target.value as TipMinuta)}>
            {(Object.keys(TIP_MINUTA) as TipMinuta[]).map((t) => (
              <option key={t} value={t}>
                {TIP_MINUTA[t]}
              </option>
            ))}
          </select>
          <input className={`${INPUT} flex-1`} placeholder="Ce notezi…" value={text} onChange={(e) => setText(e.target.value)} />
          <Buton
            mic
            tip="primar"
            onClick={() => {
              if (!text.trim()) return;
              onMinutaAdauga(tip, text.trim());
              setText("");
            }}
          >
            Notează
          </Buton>
        </div>
      </div>
    </>
  );
}
