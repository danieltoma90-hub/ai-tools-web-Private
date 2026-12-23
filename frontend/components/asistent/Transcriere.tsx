"use client";
// Transcrierea pe două coloane: originalul (ora, vorbitorul, limba frazei, cuvintele nesigure
// subliniate) și traducerea în limba aleasă. Liniile de subiect arată trecerile din agendă.
import { useEffect, useRef, useState } from "react";
import { bucatiText } from "@/lib/asistent/segmente";
import { COD_LIMBA, NUME_LIMBA, culoareVorbitor, etichetaVorbitor, hms, type Segment, type SubiectAgenda } from "@/lib/asistent/tipuri";

type Props = {
  segmente: Segment[];
  deschis: Segment | null;
  provizoriu: { text: string; cod: string };
  nume: Record<string, string>;
  /** Codul cu care s-a unit un cod (de mână sau recunoscut după voce); rândurile lui arată ca ale aceluia. */
  radacina: Record<string, string>;
  limbaCurenta: string;
  traducere: string;
  treceri: { subiect: string; ms: number }[];
  agenda: SubiectAgenda[];
  focus: number | null;
  onAsculta: (ms: number) => void;
  onVorbitor: (cod: string) => void;
};

export default function Transcriere(p: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [lipit, setLipit] = useState(true);
  const titluri = Object.fromEntries(p.agenda.map((t) => [t.id, t.titlu]));

  // coboară și când sosește traducerea: vine după original, adesea în liniște, și lungește rândul
  useEffect(() => {
    if (lipit && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [p.segmente, p.deschis, p.provizoriu.text, lipit]);

  useEffect(() => {
    if (p.focus === null || !ref.current) return;
    const tinta = ref.current.querySelector(`[data-ms="${p.focus}"]`) ?? [...ref.current.querySelectorAll<HTMLElement>("[data-start]")]
      .find((el) => Number(el.dataset.start) >= (p.focus ?? 0));
    if (tinta) {
      tinta.scrollIntoView({ block: "center", behavior: "smooth" });
      tinta.classList.add("ring-2", "ring-amber-300");
      setTimeout(() => tinta.classList.remove("ring-2", "ring-amber-300"), 2500);
    }
  }, [p.focus]);

  const randuri: ({ tip: "seg"; s: Segment; deschis?: boolean } | { tip: "subiect"; titlu: string; ms: number })[] = [];
  const treceri = [...p.treceri].sort((a, b) => a.ms - b.ms);
  let ti = 0;
  const toate = p.deschis ? [...p.segmente, p.deschis] : p.segmente;
  for (const s of toate) {
    while (ti < treceri.length && treceri[ti].ms <= s.start) {
      randuri.push({ tip: "subiect", titlu: titluri[treceri[ti].subiect] ?? treceri[ti].subiect, ms: treceri[ti].ms });
      ti++;
    }
    randuri.push({ tip: "seg", s, deschis: s === p.deschis });
  }
  while (ti < treceri.length) {
    randuri.push({ tip: "subiect", titlu: titluri[treceri[ti].subiect] ?? treceri[ti].subiect, ms: treceri[ti].ms });
    ti++;
  }

  return (
    <div className="bg-white border border-[#e2e5f0] rounded-xl flex flex-col min-h-0 h-full">
      <div className={`grid ${p.traducere ? "md:grid-cols-2" : ""} text-[11px] font-semibold text-slate-500 border-b border-slate-100 px-3 py-1.5`}>
        <span>Original · limba setată: {NUME_LIMBA[p.limbaCurenta] ?? p.limbaCurenta}</span>
        {p.traducere && <span className="hidden md:block pl-3">Traducere · {NUME_LIMBA[p.traducere] ?? p.traducere}</span>}
      </div>
      <div
        ref={ref}
        className="overflow-auto flex-1 px-3 py-2 flex flex-col gap-1.5"
        onScroll={(e) => {
          const el = e.currentTarget;
          setLipit(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
        }}
      >
        {randuri.length === 0 && <p className="text-xs text-slate-400 py-6 text-center">Ascult… prima frază apare aici.</p>}
        {randuri.map((r, i) =>
          r.tip === "subiect" ? (
            <div key={`t${i}`} className="text-[11px] text-[#18257f] font-semibold text-center py-1" data-ms={r.ms}>
              — Subiect: {r.titlu}, de la {hms(r.ms)} —
            </div>
          ) : (
            <Rand
              key={`s${r.s.n}-${r.deschis ? "d" : ""}`}
              s={r.s}
              esteDeschis={!!r.deschis}
              nume={p.nume}
              radacina={p.radacina}
              limbaCurenta={p.limbaCurenta}
              traducere={p.traducere}
              onAsculta={p.onAsculta}
              onVorbitor={p.onVorbitor}
            />
          )
        )}
        {p.provizoriu.text && (
          <p className="text-xs text-slate-400 italic pl-[84px]">
            {p.provizoriu.cod && <CodProvizoriu cod={p.radacina[p.provizoriu.cod] ?? p.provizoriu.cod} />}
            {p.provizoriu.text}
          </p>
        )}
      </div>
      {!lipit && (
        <button type="button" onClick={() => setLipit(true)} className="text-[11px] text-[#18257f] font-semibold py-1 border-t border-slate-100">
          ↓ Înapoi la ce se spune acum
        </button>
      )}
    </div>
  );
}

function CodProvizoriu({ cod }: { cod: string }) {
  return (
    <span className="not-italic font-semibold mr-1" style={{ color: culoareVorbitor(cod) }}>
      {cod}
    </span>
  );
}

function Rand({
  s,
  esteDeschis,
  nume,
  radacina,
  limbaCurenta,
  traducere,
  onAsculta,
  onVorbitor,
}: Pick<Props, "nume" | "radacina" | "limbaCurenta" | "traducere" | "onAsculta" | "onVorbitor"> & {
  s: Segment;
  esteDeschis: boolean;
}) {
  const alta = s.limba && s.limba !== limbaCurenta;
  // traducerea vine pe bucăți, cu spațiile ei; o arătăm curată
  const trad = (s.trad ?? "").replace(/\s+/g, " ").trim();
  // un cod unit arată ca acela cu care s-a unit; codul lui rămâne mic, în gri, ca să se poată separa
  const rad = radacina[s.v] ?? s.v;
  const culoare = culoareVorbitor(rad);
  return (
    <div className={`grid ${traducere ? "md:grid-cols-2" : ""} gap-x-3 rounded-md px-1 ${esteDeschis ? "opacity-70" : ""}`} data-start={s.start}>
      <div className="flex gap-2 text-xs leading-relaxed">
        <button type="button" className="text-[10.5px] text-slate-400 tabular-nums shrink-0 w-[52px] text-left hover:text-[#18257f]" onClick={() => onAsculta(s.start)} title="Ascultă din acest moment">
          {hms(s.start)}
        </button>
        <div className="min-w-0">
          <button
            type="button"
            onClick={() => onVorbitor(s.v)}
            className="font-semibold mr-1.5 inline-flex items-center gap-1"
            style={{ color: culoare }}
            title={rad === s.v ? "Deschide rândul vorbitorului" : `${s.v}, unit cu ${rad} — deschide rândul vorbitorului`}
          >
            <span className="w-2 h-2 rounded-full inline-block" style={{ background: culoare }} />
            {etichetaVorbitor(rad, nume[rad])}
            {(nume[rad] || rad !== s.v) && <span className="text-[10px] text-slate-400 font-normal">{s.v}</span>}
          </button>
          {s.limba && (
            <span className={`text-[10px] font-semibold mr-1 ${alta ? "text-amber-700" : "text-slate-400"}`}>
              {COD_LIMBA[s.limba] ?? s.limba}
              {alta ? " · altă limbă" : ""}
            </span>
          )}
          {bucatiText(s).map((b, i) =>
            b.nesigur ? (
              <button
                key={i}
                type="button"
                onClick={() => onAsculta(s.start)}
                className="underline decoration-wavy decoration-amber-500 underline-offset-2 hover:bg-amber-50"
                title={`Motorul nu e sigur (${Math.round(b.conf * 100)}%) — ascultă`}
              >
                {b.text}
              </button>
            ) : (
              <span key={i}>{b.text}</span>
            )
          )}
        </div>
      </div>
      {traducere && (
        <div className="text-xs leading-relaxed text-slate-600 md:pl-3 md:border-l border-slate-100 pl-[60px]">
          {s.limba === traducere ? <span className="text-slate-400 italic">— deja în {NUME_LIMBA[traducere]}</span> : trad || <span className="text-slate-300">…</span>}
        </div>
      )}
    </div>
  );
}
