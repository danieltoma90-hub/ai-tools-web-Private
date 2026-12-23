"use client";
// După ședință: transcrierea finală, vorbitorii și subiectele, locurile de verificat (cu
// corectura de cuvinte, notată pe limbă), minuta F.05 / Fit-Gap, comparația cu minuta făcută
// din VTT-ul Teams, păstrarea și ștergerea ședinței.
import { useEffect, useMemo, useRef, useState } from "react";
import OptiuniMinutaPanel, { OPTIUNI_IMPLICITE, type OptiuniMinuta } from "@/components/OptiuniMinuta";
import { api, asteaptaJob, urca, type JobComparatie, type JobFinal, type JobMinuta } from "@/lib/asistent/api";
import { Redare } from "@/lib/asistent/audio";
import {
  COD_LIMBA,
  culoareVorbitor,
  dataLocala,
  etichetaVorbitor,
  hms,
  oraLocala,
  type Comparatie,
  type Final,
  type ItemMinuta,
  type Sesiune,
  type TipMinuta,
} from "@/lib/asistent/tipuri";
import { Bifa, Buton, Camp, Eticheta, INPUT, Mesaj, Pas, descarcaBase64, dolari } from "./ui";

type Props = {
  sesiune: Sesiune;
  jobId: string | null;
  numeUtilizator: string;
  onSesiune: (s: Sesiune) => void;
  onInapoi: () => void;
};

const PASI_INCHEIERE: Record<string, string> = {
  verificari: "Caut locurile de verificat și verific sensul…",
};

function etichetaPas(pas: string): string {
  const a = /^audio:(\d+)\/(\d+)$/.exec(pas);
  if (a) return `Reunesc înregistrarea (${a[1]} din ${a[2]})…`;
  const t = /^transcriere:(\d+)\/(\d+)$/.exec(pas);
  if (t) return `Transcrierea finală pe înregistrarea completă (${t[1]} din ${t[2]})… durează câteva minute.`;
  return PASI_INCHEIERE[pas] ?? "Se procesează…";
}

const TIP_LOC: Record<string, string> = {
  motor: "motorul nesigur",
  sens: "nu are sens în context",
  suprapunere: "suprapunere",
  nume: "nume",
};

export default function DupaSedinta({ sesiune, jobId, numeUtilizator, onSesiune, onInapoi }: Props) {
  const s = sesiune;
  const [final, setFinal] = useState<Final | null>(sesiune.final_date ?? null);
  const [pas, setPas] = useState("");
  const [eroare, setEroare] = useState("");
  const [rata, setRata] = useState<Record<string, { cuvinte: number; corectate: number; rata: number }>>({});

  // încheierea rulează pe server; o urmărim până e gata
  useEffect(() => {
    if (s.stare !== "procesare") return;
    let anulat = false;
    (async () => {
      try {
        if (jobId) {
          const r = await asteaptaJob<JobFinal>(jobId, (p) => setPas(etichetaPas(p)), () => anulat);
          if (r.sesiune) {
            onSesiune({ ...r.sesiune, final_date: r.final ?? null });
            setFinal(r.final ?? null);
          }
        } else {
          while (!anulat) {
            await new Promise((ok) => setTimeout(ok, 4000));
            const x = await api.sesiune(s.id);
            if (x.stare !== "procesare") {
              onSesiune(x);
              setFinal(x.final_date ?? null);
              break;
            }
          }
        }
      } catch (e) {
        if (!anulat) setEroare(e instanceof Error ? e.message : "Încheierea a eșuat");
      }
    })();
    return () => {
      anulat = true;
    };
  }, [s.stare, s.id, jobId, onSesiune]);

  const redare = useMemo(
    () =>
      new Redare(
        () => s.audio.rulari,
        () => null,
        (nr) => api.audioUrls(s.id, nr).then((x) => x.urls)
      ),
    [s.id, s.audio.rulari]
  );
  const [mesajRedare, setMesajRedare] = useState("");
  const asculta = (ms: number) => {
    setMesajRedare("");
    redare.reda(ms).catch((e) => setMesajRedare(e instanceof Error ? e.message : "Nu se poate reda"));
  };

  if (s.stare === "procesare") {
    return (
      <div className="flex flex-col gap-3">
        <Mesaj>{pas || "Închei ședința: reunesc înregistrarea și pornesc transcrierea finală…"}</Mesaj>
        {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      </div>
    );
  }

  const nume: Record<string, string> = {};
  for (const v of s.vorbitori_lista) if (v.nume) nume[v.cod] = v.nume;
  const f = s.final;
  const segmente = final?.segmente ?? s.segmente;

  async function salveazaFinal(corp: Parameters<typeof api.modificaFinal>[1]) {
    try {
      const r = await api.modificaFinal(s.id, corp);
      onSesiune(r);
      if (r.final_date) setFinal(r.final_date);
      setRata(r.rata_corecturi);
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Salvarea a eșuat");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-green-50 border border-green-200 rounded-xl p-4 flex flex-wrap items-center gap-4">
        <span className="text-2xl">✅</span>
        <div className="flex-1 min-w-[220px]">
          <p className="font-semibold text-green-800">
            Ședința s-a încheiat · {hms(s.durata_ms)}
          </p>
          <p className="text-xs text-green-700">
            {s.partener.nume} · {s.subiect || "fără subiect"} · înregistrarea și transcrierea sunt salvate.
          </p>
        </div>
        <Kpi n={f.decizii ?? 0} eticheta="decizii" />
        <Kpi n={f.actiuni ?? 0} eticheta="acțiuni" />
        <Kpi n={f.deschise ?? 0} eticheta="puncte deschise" />
        <Kpi n={f.de_verificat ?? final?.de_verificat.length ?? 0} eticheta="locuri de verificat" />
      </div>
      {f.stare === "eroare" && (
        <Mesaj ton="eroare">
          {f.eroare}{" "}
          <button
            type="button"
            className="underline"
            onClick={async () => {
              const { job_id } = await api.incheie(s.id);
              onSesiune({ ...s, stare: "procesare" });
              void job_id;
            }}
          >
            Reîncearcă încheierea
          </button>
        </Mesaj>
      )}
      {(final?.avertizari ?? f.avertizari ?? []).map((a, i) => (
        <Mesaj key={i} ton="atentie">
          {a}
        </Mesaj>
      ))}
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      {mesajRedare && <Mesaj ton="atentie">{mesajRedare}</Mesaj>}

      <Verificari s={s} final={final} onAplicaNume={(propuneri) => void salveazaFinal({ vorbitori: propuneri })} />
      <VorbitoriSubiecte s={s} final={final} numeUtilizator={numeUtilizator} onAsculta={asculta} onSalveaza={(v) => void salveazaFinal({ vorbitori: v })} />
      <DeVerificat final={final} nume={nume} rata={rata} onAsculta={asculta} onCorecteaza={(n, inainte, dupa) => void salveazaFinal({ corectura: { n, inainte, dupa } })} segmente={segmente} />
      <PentruMinutaFinal key={s.ver} items={s.pentru_minuta} onSalveaza={(items) => void salveazaFinal({ pentru_minuta: items })} />
      <GenereazaMinuta s={s} onSesiune={onSesiune} />
      <Compara s={s} onSesiune={onSesiune} />
      <Salvata s={s} rata={rata} onSters={onInapoi} />
    </div>
  );
}

function Kpi({ n, eticheta }: { n: number; eticheta: string }) {
  return (
    <div className="bg-white border border-green-200 rounded-lg px-3 py-1.5 text-center min-w-[84px]">
      <b className="text-lg text-[#1e3a5f] tabular-nums">{n}</b>
      <span className="block text-[10.5px] text-slate-500">{eticheta}</span>
    </div>
  );
}

function Verificari({ s, final, onAplicaNume }: { s: Sesiune; final: Final | null; onAplicaNume: (v: Record<string, { nume: string; cum: string }>) => void }) {
  const [propuneri, setPropuneri] = useState<Record<string, { nume: string; voturi: number }> | null>(null);
  const [lucru, setLucru] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const loc = final?.de_verificat ?? [];
  const sursa = final?.sursa === "soniox" ? "gata, pe înregistrarea completă" : final?.sursa === "vtt" ? "din VTT-ul Teams" : "din transcrierea live";

  async function vtt(fisier: File | undefined) {
    if (!fisier) return;
    setLucru("Citesc VTT-ul Teams…");
    try {
      const semnat = await api.semneazaVttNume(s.id, fisier.name);
      await urca(semnat, fisier, "text/vtt");
      const r = await api.vttNume(s.id);
      setPropuneri(r.propuneri);
      setLucru(Object.keys(r.propuneri).length ? "" : "N-am putut potrivi niciun nume din VTT (prea puțin text comun).");
    } catch (e) {
      setLucru(e instanceof Error ? e.message : "VTT-ul nu s-a putut citi");
    }
  }

  return (
    <Pas titlu="Pasul 1 · Verificările de la final">
      <ul className="flex flex-col gap-1 text-xs">
        <Rand t="Transcrierea finală (separă vocile mai sigur decât varianta live)" v={sursa} />
        <Rand t="Cuvinte de care motorul nu e sigur" v={`${loc.filter((x) => x.tip === "motor").length} locuri`} />
        <Rand t="Claude a verificat sensul" v={s.setari.verificare_sens ? `${loc.filter((x) => x.tip === "sens").length} locuri` : "oprit"} />
        <Rand t="Suprapuneri (doi vorbitori deodată)" v={`${loc.filter((x) => x.tip === "suprapunere").length}`} />
        <Rand t="A doua transcriere, cu alt motor" v="task separat" off />
      </ul>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-600">
          Ai și transcrierea din Teams? Iau din ea numele celor conectați de pe contul lor <Eticheta>opțional</Eticheta>
        </span>
        <Buton mic tip="tertiar" onClick={() => ref.current?.click()}>
          Încarcă VTT
        </Buton>
        <input ref={ref} type="file" accept=".vtt" className="hidden" onChange={(e) => void vtt(e.target.files?.[0])} />
      </div>
      {lucru && <Mesaj>{lucru}</Mesaj>}
      {propuneri && Object.keys(propuneri).length > 0 && (
        <div className="flex flex-col gap-1 text-xs">
          {Object.entries(propuneri).map(([cod, p]) => (
            <span key={cod}>
              <b style={{ color: culoareVorbitor(cod) }}>{cod}</b> → {p.nume} <span className="text-slate-400">({p.voturi} replici potrivite)</span>
            </span>
          ))}
          <div>
            <Buton
              mic
              tip="primar"
              onClick={() => {
                onAplicaNume(Object.fromEntries(Object.entries(propuneri).map(([c, p]) => [c, { nume: p.nume, cum: "din VTT-ul Teams" }])));
                setPropuneri(null);
              }}
            >
              Aplică numele
            </Buton>
          </div>
        </div>
      )}
    </Pas>
  );
}

function Rand({ t, v, off }: { t: string; v: string; off?: boolean }) {
  return (
    <li className="flex items-center justify-between gap-2 border-b border-slate-50 py-1">
      <span>{t}</span>
      <span className={off ? "text-slate-400" : "text-green-700 font-semibold"}>{v}</span>
    </li>
  );
}

function VorbitoriSubiecte({
  s,
  final,
  numeUtilizator,
  onAsculta,
  onSalveaza,
}: {
  s: Sesiune;
  final: Final | null;
  numeUtilizator: string;
  onAsculta: (ms: number) => void;
  onSalveaza: (v: Record<string, { nume: string; cum?: string }>) => void;
}) {
  const [edit, setEdit] = useState<Record<string, string>>({});
  const st = new Map<string, { n: number; prima: number }>();
  for (const x of final?.segmente ?? s.segmente) {
    const d = st.get(x.v) ?? { n: 0, prima: x.start };
    d.n++;
    d.prima = Math.min(d.prima, x.start);
    st.set(x.v, d);
  }
  const coduri = [...new Set([...s.vorbitori_lista.map((v) => v.cod), ...st.keys()])].sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10));
  const intervale = final?.intervale ?? {};
  return (
    <Pas titlu="Pasul 2 · Vorbitorii și subiectele" sub="Numele din ședință trec pe transcrierea finală după timp. Ce rămâne nenumit apare în minută ca „Vorbitor N”.">
      <datalist id="asistent-participanti-final">
        {s.setari.participanti.map((x) => (
          <option key={x.nume} value={x.nume} />
        ))}
      </datalist>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-slate-500">
            <th className="py-1 font-medium">Cod</th>
            <th className="font-medium">Nume</th>
            <th className="font-medium">Cum</th>
            <th className="font-medium">Intervenții</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {coduri.map((cod) => {
            const v = s.vorbitori_lista.find((x) => x.cod === cod);
            const valoare = edit[cod] ?? v?.nume ?? "";
            return (
              <tr key={cod} className="border-t border-slate-100">
                <td className="py-1 font-bold" style={{ color: culoareVorbitor(cod) }}>
                  {cod}
                  {final?.coduri_noi.includes(cod) && <span className="ml-1 text-[10px] font-normal text-amber-700">nou la final</span>}
                </td>
                <td>
                  <input
                    list="asistent-participanti-final"
                    className={`${INPUT} py-0.5 w-56 ${valoare ? "" : "border-amber-300"}`}
                    placeholder={etichetaVorbitor(cod)}
                    value={valoare}
                    onChange={(e) => setEdit({ ...edit, [cod]: e.target.value })}
                    onBlur={() => {
                      if (edit[cod] !== undefined && edit[cod] !== (v?.nume ?? "")) onSalveaza({ [cod]: { nume: edit[cod].trim() } });
                    }}
                  />
                </td>
                <td className="text-slate-500">{v?.unit_cu ? `unit cu ${v.unit_cu}` : v?.cum || "—"}</td>
                <td className="tabular-nums">{st.get(cod)?.n ?? 0}</td>
                <td className="text-right whitespace-nowrap">
                  <Buton mic tip="tertiar" onClick={() => onSalveaza({ [cod]: { nume: numeUtilizator, cum: "tu („Sunt eu”)" } })}>
                    Sunt eu
                  </Buton>{" "}
                  <Buton mic tip="tertiar" onClick={() => onAsculta(st.get(cod)?.prima ?? 0)}>
                    ▶
                  </Buton>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div>
        <p className="text-[11px] font-semibold text-slate-600 mb-1">Subiectele discutate, după agenda din ședință</p>
        <ul className="flex flex-col gap-0.5 text-xs">
          {s.agenda.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 border-b border-slate-50 py-1">
              <span>
                {t.titlu} {t.adaugat_in_sedinta && <Eticheta>adăugat în ședință</Eticheta>}
              </span>
              <span className={`tabular-nums ${intervale[t.id] ? "text-slate-600" : "text-amber-700"}`}>
                {intervale[t.id] ? intervale[t.id].map(([a, b]) => `${hms(a)}–${hms(b)}`).join(" · ") : "nediscutat → punct deschis"}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Pas>
  );
}

function DeVerificat({
  final,
  nume,
  segmente,
  rata,
  onAsculta,
  onCorecteaza,
}: {
  final: Final | null;
  nume: Record<string, string>;
  segmente: Final["segmente"];
  rata: Record<string, { cuvinte: number; corectate: number; rata: number }>;
  onAsculta: (ms: number) => void;
  onCorecteaza: (n: number, inainte: string, dupa: string) => void;
}) {
  const [deschis, setDeschis] = useState<number | null>(null);
  const [inainte, setInainte] = useState("");
  const [dupa, setDupa] = useState("");
  const locuri = final?.de_verificat ?? [];
  return (
    <Pas titlu="Pasul 3 · De verificat înainte de minută" sub="Fiecare loc se redă din înregistrare exact în acel moment. Corecturile tale se notează pe limbă: ele dau rata reală de greșeli a transcrierii (datele pentru ținta de 95%).">
      {locuri.length === 0 && <p className="text-xs text-slate-500">Nimic de verificat.</p>}
      <div className="flex flex-col gap-1.5 max-h-[420px] overflow-auto">
        {locuri.map((l, i) => {
          const seg = segmente.find((x) => x.start <= l.ms && x.end >= l.ms) ?? segmente.find((x) => x.start >= l.ms);
          return (
            <div key={i} className="border border-slate-200 rounded-lg p-2 text-xs flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="text-[#18257f] underline tabular-nums" onClick={() => onAsculta(l.ms)}>
                  ▶ {hms(l.ms)}
                </button>
                <Eticheta ton={l.tip === "sens" ? "galben" : "gri"}>{TIP_LOC[l.tip] ?? l.tip}</Eticheta>
                {l.auzit && <span>auzit: {l.auzit}</span>}
                {seg && (
                  <Buton
                    mic
                    tip="fantoma"
                    onClick={() => {
                      setDeschis(deschis === i ? null : i);
                      setInainte(l.tip === "motor" ? l.auzit.replace(/[„”]/g, "").split(",")[0].trim() : "");
                      setDupa("");
                    }}
                  >
                    Corectează
                  </Buton>
                )}
              </div>
              <p className="text-slate-600">{l.text}</p>
              {seg && deschis === i && (
                <div className="bg-[#f7f8fc] rounded-md p-2 flex flex-col gap-1.5">
                  <p>
                    <b style={{ color: culoareVorbitor(seg.v) }}>{nume[seg.v] ?? etichetaVorbitor(seg.v)}</b>{" "}
                    <span className="text-slate-400">{COD_LIMBA[seg.limba] ?? seg.limba}</span>: {seg.text}
                  </p>
                  <div className="flex flex-wrap gap-1.5 items-end">
                    <Camp eticheta="Scris greșit">
                      <input className={INPUT} value={inainte} onChange={(e) => setInainte(e.target.value)} />
                    </Camp>
                    <Camp eticheta="Corect">
                      <input className={INPUT} value={dupa} onChange={(e) => setDupa(e.target.value)} />
                    </Camp>
                    <Buton
                      mic
                      tip="primar"
                      disabled={!inainte || !seg.text.includes(inainte)}
                      onClick={() => {
                        onCorecteaza(seg.n, inainte, dupa);
                        setDeschis(null);
                      }}
                    >
                      Salvează corectura
                    </Buton>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {Object.keys(rata).length > 0 && (
        <p className="text-[11px] text-slate-500">
          Corecturi pe limbă:{" "}
          {Object.entries(rata)
            .map(([l, x]) => `${COD_LIMBA[l] ?? l} ${x.corectate}/${x.cuvinte} cuvinte (${x.rata}%)`)
            .join(" · ")}
        </p>
      )}
    </Pas>
  );
}

const TIP_ITEM: Record<TipMinuta, string> = { decizie: "Decizie", actiune: "Acțiune", deschis: "Punct deschis", moment: "Moment marcat" };

function PentruMinutaFinal({ items, onSalveaza }: { items: ItemMinuta[]; onSalveaza: (i: ItemMinuta[]) => void }) {
  const [lista, setLista] = useState(items);
  const [schimbat, setSchimbat] = useState(false);
  const set = (l: ItemMinuta[]) => {
    setLista(l);
    setSchimbat(true);
  };
  return (
    <Pas titlu="Pentru minută" sub="Ce ai notat în ședință. Intră în minută ca notițe ale echipei, la locul lor." optional>
      {lista.length === 0 && <p className="text-xs text-slate-500">Nimic notat.</p>}
      {lista.map((it) => (
        <div key={it.id} className="flex items-start gap-2 text-xs">
          <select className={`${INPUT} py-0.5`} value={it.tip} onChange={(e) => set(lista.map((x) => (x.id === it.id ? { ...x, tip: e.target.value as TipMinuta } : x)))}>
            {(Object.keys(TIP_ITEM) as TipMinuta[]).map((t) => (
              <option key={t} value={t}>
                {TIP_ITEM[t]}
              </option>
            ))}
          </select>
          <span className="text-slate-400 tabular-nums pt-1">{hms(it.ms)}</span>
          <textarea rows={1} className={`${INPUT} flex-1`} value={it.text} onChange={(e) => set(lista.map((x) => (x.id === it.id ? { ...x, text: e.target.value } : x)))} />
          <button type="button" className="text-slate-400 hover:text-red-600 pt-1" onClick={() => set(lista.filter((x) => x.id !== it.id))}>
            ✕
          </button>
        </div>
      ))}
      {schimbat && (
        <div>
          <Buton
            mic
            tip="primar"
            onClick={() => {
              onSalveaza(lista);
              setSchimbat(false);
            }}
          >
            Salvează lista
          </Buton>
        </div>
      )}
    </Pas>
  );
}

function GenereazaMinuta({ s, onSesiune }: { s: Sesiune; onSesiune: (s: Sesiune) => void }) {
  const [optiuni, setOptiuni] = useState<OptiuniMinuta>(OPTIUNI_IMPLICITE);
  const [agendaCapitole, setAgendaCapitole] = useState(true);
  const [model, setModel] = useState(s.setari.model_doc);
  const [lucru, setLucru] = useState("");
  const [eroare, setEroare] = useState("");
  const [rezultat, setRezultat] = useState<JobMinuta | null>(null);

  async function genereaza() {
    setLucru("Pornesc generarea…");
    setEroare("");
    setRezultat(null);
    try {
      if (model !== s.setari.model_doc) onSesiune(await api.modifica(s.id, { setari: { model_doc: model } }));
      const { job_id } = await api.minuta(s.id, { ...optiuni, agenda_capitole: agendaCapitole });
      const r = await asteaptaJob<JobMinuta>(job_id, (p) => {
        const m = /^extrageri:(\d+)\/(\d+)$/.exec(p);
        setLucru(m ? `Analizez transcrierea — ${m[1]} din ${m[2]} extrageri gata…` : p === "building" ? "Construiesc documentul Word…" : "Se procesează…");
      });
      setRezultat(r);
      onSesiune(await api.sesiune(s.id));
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Minuta nu s-a putut genera");
    } finally {
      setLucru("");
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <OptiuniMinutaPanel value={optiuni} onChange={setOptiuni} titlu="Pasul 4 · Opțiuni minută" />
      <Pas titlu="Pasul 5 · Generează minuta" sub="Minuta se scrie din transcrierea originală (nu din traducere), cu lista „Pentru minută” și contextul bifat, cu generatorul F.05 al modulului Minută.">
        <Bifa checked={agendaCapitole} onChange={setAgendaCapitole}>
          Capitolele urmează subiectele din agendă, cu tot ce s-a spus la fiecare, chiar dacă discuția a revenit la el.
        </Bifa>
        <div className="flex flex-wrap items-end gap-3">
          <Camp eticheta="Modelul pentru minută">
            <select className={INPUT} value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="claude-opus-5-5">Claude Opus 5.5</option>
              <option value="claude-fable-5-2">Claude Fable 5.2</option>
            </select>
          </Camp>
          <Buton tip="primar" onClick={() => void genereaza()} disabled={!!lucru}>
            ✨ Generează minuta
          </Buton>
        </div>
        {lucru && <Mesaj>{lucru}</Mesaj>}
        {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
        {rezultat?.docx_b64 && (
          <Mesaj ton="ok">
            <b>{rezultat.filename}</b> e gata și e în Repository.{" "}
            <button type="button" className="underline font-semibold" onClick={() => descarcaBase64(rezultat.docx_b64 as string, rezultat.filename as string)}>
              ↓ Descarcă .docx
            </button>{" "}
            ·{" "}
            <button
              type="button"
              className="underline"
              onClick={() => window.open(URL.createObjectURL(new Blob([rezultat.preview_html ?? ""], { type: "text/html" })), "_blank")}
            >
              Previzualizează
            </button>
          </Mesaj>
        )}
        {s.minute.length > 0 && (
          <p className="text-[11px] text-slate-500">Minutele acestei ședințe: {s.minute.map((m) => m.filename).join(" · ")}</p>
        )}
      </Pas>
    </div>
  );
}

function Compara({ s, onSesiune }: { s: Sesiune; onSesiune: (s: Sesiune) => void }) {
  const [lucru, setLucru] = useState("");
  const [eroare, setEroare] = useState("");
  const [rez, setRez] = useState<Comparatie | null>(s.comparatie);
  const ref = useRef<HTMLInputElement>(null);

  async function compara(f: File | undefined) {
    if (!f) return;
    setEroare("");
    try {
      setLucru("Încarc minuta din VTT…");
      const semnat = await api.semneazaCompara(s.id, f.name);
      await urca(semnat, f);
      setLucru("Compar cele două minute…");
      const { job_id } = await api.compara(s.id);
      const r = await asteaptaJob<JobComparatie>(job_id);
      setRez(r.comparatie ?? null);
      onSesiune(await api.sesiune(s.id));
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Comparația a eșuat");
    } finally {
      setLucru("");
    }
  }

  return (
    <Pas
      titlu="Pasul 6 · Compară cu minuta din VTT"
      sub="Încarcă minuta generată de modulul Minută din VTT-ul Teams al aceleiași ședințe (.docx). Asistentul spune ce are fiecare în plus, unde se contrazic și ce nume sau cifre diferă."
      optional
      dreapta={
        <Buton onClick={() => ref.current?.click()} disabled={!!lucru || !s.minute.length}>
          ⬆ Minuta din VTT (.docx)
        </Buton>
      }
    >
      <input ref={ref} type="file" accept=".docx" className="hidden" onChange={(e) => void compara(e.target.files?.[0])} />
      {!s.minute.length && <p className="text-xs text-slate-500">Generează întâi minuta din Asistent (pasul 5).</p>}
      {lucru && <Mesaj>{lucru}</Mesaj>}
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      {rez && (
        <div className="flex flex-col gap-3 text-xs text-slate-700">
          <Mesaj>
            <b>Pe scurt:</b> {rez.rezumat}
          </Mesaj>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <p className="font-semibold text-[#18257f] mb-1">Doar în minuta Asistentului</p>
              <ul className="list-disc pl-4 space-y-0.5">{rez.doar_in_asistent.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
            <div>
              <p className="font-semibold text-[#18257f] mb-1">Doar în minuta din VTT</p>
              <ul className="list-disc pl-4 space-y-0.5">{rez.doar_in_vtt.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          </div>
          {rez.diferente.length > 0 && (
            <table className="w-full">
              <thead>
                <tr className="text-left text-slate-500">
                  <th className="py-1 font-medium">Subiect</th>
                  <th className="font-medium">Asistent</th>
                  <th className="font-medium">VTT</th>
                  <th className="font-medium">Observație</th>
                </tr>
              </thead>
              <tbody>
                {rez.diferente.map((d, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="py-1 font-semibold">{d.subiect}</td>
                    <td>{d.asistent}</td>
                    <td>{d.vtt}</td>
                    <td className="text-slate-500">{d.observatie}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {rez.nume_si_cifre.length > 0 && (
            <div>
              <p className="font-semibold text-[#18257f] mb-1">Nume și cifre diferite</p>
              <ul className="list-disc pl-4 space-y-0.5">
                {rez.nume_si_cifre.map((x, i) => (
                  <li key={i}>
                    Asistent: <b>{x.asistent}</b> · VTT: <b>{x.vtt}</b> — {x.observatie}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Mesaj ton="ok">
            <b>Verdict:</b> {rez.verdict} {rez.cost_usd !== undefined && <span className="text-slate-500">({dolari(rez.cost_usd)})</span>}
          </Mesaj>
        </div>
      )}
    </Pas>
  );
}

function Salvata({ s, rata, onSters }: { s: Sesiune; rata: Record<string, { cuvinte: number; corectate: number; rata: number }>; onSters: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [lucru, setLucru] = useState(false);
  const c = s.cost_public;
  return (
    <Pas titlu="Ședința salvată">
      <div className="grid gap-1 text-xs md:grid-cols-2">
        <p>
          <b>Unde:</b> {s.partener.nume} › {dataLocala(s.creat)} · {s.subiect || "fără subiect"}
        </p>
        <p>
          <b>La următoarea ședință:</b> apare în „Context din baza de date”
        </p>
        <p>
          <b>Acordul de înregistrare:</b> {s.acord ? `confirmat la ${oraLocala(s.acord.ora)}` : s.sursa === "live" ? "—" : "înregistrare încărcată"}
        </p>
        <p>
          <b>Înregistrarea:</b> păstrată până ștergi ședința
        </p>
        <p>
          <b>Costul ședinței:</b> {dolari(c.total_usd)} (Claude {dolari(c.claude_usd)} · Soniox {dolari(c.soniox_usd)})
        </p>
        <p>
          <b>Corecturi:</b> {s.corecturi.length}
          {Object.keys(rata).length ? " — vezi pasul 3" : ""}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {!confirm ? (
          <Buton tip="pericol" onClick={() => setConfirm(true)}>
            🗑 Șterge ședința
          </Buton>
        ) : (
          <>
            <span className="text-xs text-red-700">Se șterg înregistrarea, transcrierea, discuția și minutele. Confirmi?</span>
            <Buton
              tip="pericol"
              disabled={lucru}
              onClick={async () => {
                setLucru(true);
                await api.sterge(s.id).catch(() => {});
                onSters();
              }}
            >
              Da, șterge
            </Buton>
            <Buton tip="fantoma" onClick={() => setConfirm(false)}>
              Nu
            </Buton>
          </>
        )}
      </div>
    </Pas>
  );
}
