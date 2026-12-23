"use client";
// Pregătirea ședinței: partenerul (cu fișa din informații publice), domeniul și agenda,
// contextul din baza de date, setările ședinței și ale transcrierii, modelul și acordul.
// Fiecare schimbare se salvează singură (după o clipă), ca pregătirea să se poată relua.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, asteaptaJob, urca } from "@/lib/asistent/api";
import { Captura, type RezultatCaptare } from "@/lib/asistent/audio";
import { convertesteLaOpus, esteVtt, mb, MAX_FISIER_CONVERTIT } from "@/lib/asistent/inregistrare";
import { curataBucati } from "@/lib/asistent/bucatiIdb";
import {
  bifeazaToate,
  comutaDoc,
  gasiteAfisate,
  MAX_DOCUMENTE_CONTEXT,
  minuteVizibile,
  motiveSesiuni,
} from "@/lib/asistent/contextMinute";
import { curataVoci } from "@/lib/asistent/vociIdb";
import {
  LIMBI,
  NUME_LIMBA,
  dataLocala,
  dataOraLocala,
  hms,
  type DocContext,
  type Fisa,
  type Limba,
  type Partener,
  type RezumatSesiune,
  type Sesiune,
  type Setari,
  type StareServicii,
  type SubiectAgenda,
} from "@/lib/asistent/tipuri";
import { Bifa, Buton, Camp, Comutator, Eticheta, INPUT, Mesaj, Pas, dolari } from "./ui";
import type { JobStatus } from "@/lib/poll";

const COST_ORA = { "claude-opus-5-5": [7, 10], "claude-fable-5-2": [11, 17] } as Record<string, [number, number]>;

type Props = {
  stare: StareServicii | null;
  sesiune: Sesiune | null;
  onSesiune: (s: Sesiune | null) => void;
  onDeschide: (sid: string) => void;
  onPornesteLive: (s: Sesiune, captura: Captura, rezultat: RezultatCaptare) => void;
  onReda: (s: Sesiune) => void;
  onDirect: (s: Sesiune) => void;
  onReincarcaStare: () => void;
};

export default function Pregatire(props: Props) {
  if (!props.sesiune) return <Start {...props} />;
  return <Pasii key={`${props.sesiune.id}-${props.sesiune.stare}`} {...props} sesiune={props.sesiune} />;
}

// ── ecranul de start: ședințele mele + ședință nouă ─────────────────────────

function Start({ stare, onSesiune, onDeschide, onReincarcaStare }: Props) {
  const [lista, setLista] = useState<RezumatSesiune[] | null>(null);
  const [parteneri, setParteneri] = useState<Partener[]>([]);
  const [audioTotal, setAudioTotal] = useState(0);
  const [pid, setPid] = useState("");
  const [nou, setNou] = useState({ nume: "", tara: "" });
  const [subiect, setSubiect] = useState("");
  const [rapid, setRapid] = useState(true);
  const [lucru, setLucru] = useState(false);
  const [eroare, setEroare] = useState("");

  useEffect(() => {
    api
      .sesiuni()
      .then((r) => {
        setLista(r.sesiuni);
        setParteneri(r.parteneri);
        setAudioTotal(r.audio_total_bytes);
        // fragmentele de voce și bucățile de înregistrare rămase pe disc stau în browser doar pentru
        // ședințele mele încă în curs (vociIdb.ts, bucatiIdb.ts)
        const inCurs = new Set(r.sesiuni.filter((s) => s.stare === "live" || s.stare === "ciorna").map((s) => s.id));
        void curataVoci((sid) => inCurs.has(sid));
        void curataBucati((sid) => inCurs.has(sid));
      })
      .catch((e) => setEroare(e.message));
  }, []);

  const anterioara = useMemo(() => lista?.find((s) => s.partener.id === pid && s.stare !== "pregatire"), [lista, pid]);

  async function continua() {
    setLucru(true);
    setEroare("");
    try {
      let id = pid;
      if (pid === "__nou") {
        const p = await api.adaugaPartener(nou.nume, nou.tara, "");
        id = p.id;
      }
      const s = await api.sesiuneNoua(id, subiect, rapid && anterioara ? anterioara.id : "");
      onSesiune(s);
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Ședința nu s-a putut crea");
    } finally {
      setLucru(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <StareServiciiPanel stare={stare} onReincarca={onReincarcaStare} />
      <CumFunctioneaza />

      <Pas titlu="Ședință nouă · Pasul 1 · Partenerul" sub="Alege partenerul din lista ta sau adaugă unul nou. Fișa, glosarul și ședințele anterioare rămân la același partener, chiar dacă numele se scrie diferit.">
        <div className="flex flex-wrap items-end gap-3">
          <Camp eticheta="Partenerul">
            <select className={`${INPUT} min-w-[220px]`} value={pid} onChange={(e) => setPid(e.target.value)}>
              <option value="">— alege —</option>
              {parteneri.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nume}
                  {p.tara ? ` (${p.tara})` : ""}
                </option>
              ))}
              <option value="__nou">+ Partener nou…</option>
            </select>
          </Camp>
          {pid === "__nou" && (
            <>
              <Camp eticheta="Numele firmei">
                <input className={INPUT} value={nou.nume} onChange={(e) => setNou({ ...nou, nume: e.target.value })} placeholder="Örnek Gıda A.Ş." />
              </Camp>
              <Camp eticheta="Țara">
                <input className={`${INPUT} w-28`} value={nou.tara} onChange={(e) => setNou({ ...nou, tara: e.target.value })} placeholder="Turcia" />
              </Camp>
            </>
          )}
          <Camp eticheta="Subiectul ședinței">
            <input className={`${INPUT} min-w-[260px]`} value={subiect} onChange={(e) => setSubiect(e.target.value)} placeholder="Fluxul de aprobare și depozitele" />
          </Camp>
        </div>
        {anterioara && (
          <Bifa checked={rapid} onChange={setRapid}>
            <b>Pornire rapidă:</b> iau participanții, glosarul, limbile, modelul, manualele și contextul de la ședința din{" "}
            {dataLocala(anterioara.creat)} („{anterioara.subiect || "fără subiect"}”), iar minuta ei intră și ea în context. Alte
            minute anterioare le bifezi la Pasul 3.
          </Bifa>
        )}
        {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
        <div>
          <Buton tip="primar" onClick={continua} disabled={lucru || !pid || (pid === "__nou" && !nou.nume.trim())}>
            {lucru ? "Se creează…" : "Continuă cu pregătirea →"}
          </Buton>
        </div>
      </Pas>

      <Pas
        titlu="Ședințele mele"
        sub={`Se păstrează până le ștergi. Înregistrările ocupă ${mb(audioTotal)} în Storage.`}
      >
        {lista === null ? (
          <p className="text-xs text-slate-500">Se încarcă…</p>
        ) : lista.length === 0 ? (
          <p className="text-xs text-slate-500">Nicio ședință încă.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="py-1 font-medium">Data</th>
                <th className="font-medium">Partener</th>
                <th className="font-medium">Subiect</th>
                <th className="font-medium">Stare</th>
                <th className="font-medium">Durata</th>
                <th className="font-medium">Cost</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lista.map((s) => (
                <tr key={s.id} className="border-t border-slate-100">
                  <td className="py-1.5 tabular-nums">{dataOraLocala(s.creat)}</td>
                  <td>{s.partener.nume}</td>
                  <td className="max-w-[260px] truncate">{s.subiect || "—"}</td>
                  <td>
                    <Eticheta ton={s.stare === "finala" ? "verde" : s.stare === "live" ? "galben" : s.stare === "ciorna" ? "albastru" : "gri"}>
                      {NUME_STARE[s.stare] ?? s.stare}
                    </Eticheta>
                    {s.sursa !== "live" && <span className="ml-1 text-slate-400">{s.sursa === "vtt" ? "VTT" : "fișier"}</span>}
                  </td>
                  <td className="tabular-nums">{hms(s.durata_ms)}</td>
                  <td className="tabular-nums">{dolari(s.cost_usd)}</td>
                  <td className="text-right">
                    <Buton mic tip="tertiar" onClick={() => onDeschide(s.id)}>
                      {s.stare === "live" ? "Reia" : s.stare === "ciorna" ? "Continuă" : "Deschide"}
                    </Buton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Pas>
    </div>
  );
}

/** Eticheta unei ședințe fără minută generată, în lista minutelor de bifat. */
const ETICHETA_FARA_MINUTA: Record<string, string> = { ciorna: "ciornă", live: "în curs", procesare: "se încheie" };

const NUME_STARE: Record<string, string> = {
  pregatire: "în pregătire",
  transcrisa: "transcrisă",
  live: "în curs",
  ciorna: "ciornă · oprită pentru moment",
  procesare: "se încheie",
  finala: "încheiată",
};

function StareServiciiPanel({ stare, onReincarca }: { stare: StareServicii | null; onReincarca: () => void }) {
  const [manualeLucru, setManualeLucru] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  if (!stare) return <Mesaj>Se verifică serviciile (Claude, Soniox)…</Mesaj>;
  const nManuale = stare.manuale.length;

  async function incarcaManuale(fisiere: FileList | null) {
    if (!fisiere) return;
    try {
      for (const f of Array.from(fisiere)) {
        setManualeLucru(`Încarc ${f.name}…`);
        const semnat = await api.semneazaManual(f.name, f.size);
        await urca(semnat, f);
        setManualeLucru(`Extrag textul din ${f.name}…`);
        const { job_id } = await api.incarcaManual(f.name);
        await asteaptaJob(job_id);
      }
      setManualeLucru("");
      onReincarca();
    } catch (e) {
      setManualeLucru(e instanceof Error ? e.message : "Încărcarea a eșuat");
    }
  }

  return (
    <div className="grid gap-2 md:grid-cols-3">
      <Mesaj ton={stare.claude ? "ok" : "eroare"}>
        <b>Claude:</b> {stare.claude ? "configurat" : "lipsește ANTHROPIC_API_KEY pe server"}
      </Mesaj>
      <Mesaj ton={stare.soniox.ok ? "ok" : "eroare"}>
        <b>Soniox (transcrierea):</b> {stare.soniox.mesaj}
        {stare.soniox.sold && (
          <>
            {" "}
            Sold: <b>{dolari(stare.soniox.sold.disponibil_usd)}</b>
            {stare.soniox.sold.epuizat ? " — epuizat!" : ""}
          </>
        )}
      </Mesaj>
      <Mesaj ton={nManuale >= 8 ? "ok" : "atentie"}>
        <b>Manuale Charisma CORE:</b> {nManuale}/8 pe server.
        {stare.admin && nManuale < 8 && (
          <>
            {" "}
            <button type="button" className="underline font-semibold" onClick={() => inputRef.current?.click()}>
              Încarcă manualele (.docx)
            </button>
            <input ref={inputRef} type="file" accept=".docx" multiple className="hidden" onChange={(e) => incarcaManuale(e.target.files)} />
            {manualeLucru && <span className="block mt-1">{manualeLucru}</span>}
          </>
        )}
      </Mesaj>
    </div>
  );
}

function CumFunctioneaza() {
  return (
    <details className="bg-white border border-[#e2e5f0] rounded-xl p-4 text-xs text-slate-600 leading-relaxed">
      <summary className="cursor-pointer text-sm font-bold text-[#18257f]">ℹ️ Cum funcționează</summary>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <div>
          <p className="font-semibold text-slate-700 mb-1">Drumul sunetului</p>
          <p>
            Pagina ascultă microfonul tău și sunetul ședinței online (Teams, Zoom, în browser sau aplicație). Le trimite
            direct la Soniox, care le transcrie și le traduce live, și păstrează înregistrarea pe bucăți în Storage. Nu
            intră niciun „bot” în ședință. În ședințele online folosește căști, altfel microfonul prinde difuzoarele.
          </p>
        </div>
        <div>
          <p className="font-semibold text-slate-700 mb-1">Cum ne asigurăm că se înțelege tot</p>
          <p>
            Cuvintele de care motorul nu e sigur sunt subliniate și se pot asculta. Glosarul ajută motorul la nume și
            termeni. La final, transcrierea se reface pe înregistrarea completă, iar Claude verifică sensul. Ce rămâne
            nesigur intră în minută cu [CLARIFICARE NEEDED], nu ca sigur.
          </p>
        </div>
        <div>
          <p className="font-semibold text-slate-700 mb-1">Față de Teams</p>
          <p>
            Merge și în ședințele în care nu poți porni transcrierea Teams, recunoaște turca, engleza și româna în
            aceeași ședință și leagă ce se spune de minutele anterioare. Poți rula Asistentul și pe o înregistrare
            existentă, ca să compari minuta cu cea făcută din VTT.
          </p>
        </div>
      </div>
    </details>
  );
}

// ── pașii pregătirii ────────────────────────────────────────────────────────

function Pasii({ stare, sesiune, onSesiune, onPornesteLive, onReda, onDirect }: Props & { sesiune: Sesiune }) {
  const [s, setS] = useState(sesiune);
  const [eroare, setEroare] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deTrimis = useRef<Parameters<typeof api.modifica>[1]>({});

  function modifica(p: { subiect?: string; setari?: Partial<Setari>; agenda?: SubiectAgenda[]; context?: DocContext[] }) {
    setS((x) => ({
      ...x,
      ...(p.subiect !== undefined ? { subiect: p.subiect } : {}),
      ...(p.setari ? { setari: { ...x.setari, ...p.setari } } : {}),
      ...(p.agenda ? { agenda: p.agenda } : {}),
      ...(p.context ? { context: { ...x.context, documente: p.context } } : {}),
    }));
    const d = deTrimis.current;
    if (p.subiect !== undefined) d.subiect = p.subiect;
    if (p.setari) d.setari = { ...(d.setari ?? {}), ...p.setari };
    if (p.agenda) d.agenda = p.agenda.map((t) => ({ id: t.id, titlu: t.titlu, motiv: t.motiv }));
    if (p.context) d.context = p.context;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(trimite, 700);
  }

  async function trimite() {
    const corp = deTrimis.current;
    deTrimis.current = {};
    if (!Object.keys(corp).length) return;
    try {
      const nou = await api.modifica(s.id, corp);
      setEroare("");
      setS((x) => ({ ...nou, setari: x.setari, agenda: x.agenda.length === nou.agenda.length ? nou.agenda : x.agenda }));
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Salvarea a eșuat");
    }
  }

  async function asiguraSalvat() {
    if (timer.current) clearTimeout(timer.current);
    await trimite();
  }

  const st = s.setari;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-[#1e3a5f]">
            {s.partener.nume} · <span className="font-normal">{s.subiect || "fără subiect"}</span>
          </p>
          <p className="text-[11px] text-slate-500">Pregătirea se salvează singură. Ședința începe abia la butonul de acord.</p>
        </div>
        <Buton mic tip="fantoma" onClick={() => onSesiune(null)}>
          ← Ședințele mele
        </Buton>
      </div>
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}

      <PasPartener sesiune={s} model={st.model_doc} />
      <PasAgenda sesiune={s} modifica={modifica} />
      <PasContext sesiune={s} stare={stare} modifica={modifica} />
      <PasSedinta sesiune={s} modifica={modifica} />
      <PasTranscriere setari={st} modifica={modifica} />
      <PasModel setari={st} modifica={modifica} />
      <PasPornire
        sesiune={s}
        stare={stare}
        inainte={asiguraSalvat}
        onPornesteLive={onPornesteLive}
        onSesiune={onSesiune}
        onReda={onReda}
        onDirect={onDirect}
      />
    </div>
  );
}

type Modifica = (p: { subiect?: string; setari?: Partial<Setari>; agenda?: SubiectAgenda[]; context?: DocContext[] }) => void;

function PasPartener({ sesiune, model }: { sesiune: Sesiune; model: string }) {
  const [fisa, setFisa] = useState<Fisa | null>(null);
  const [veche, setVeche] = useState(false);
  const [lucru, setLucru] = useState("");
  const [eroare, setEroare] = useState("");
  const pid = sesiune.partener.id;

  useEffect(() => {
    api
      .fisa(pid)
      .then((r) => {
        setFisa(r.fisa);
        setVeche(r.veche);
      })
      .catch(() => {});
  }, [pid]);

  async function cauta() {
    setLucru("Caut informații publice (căutare web)… durează 1–2 minute.");
    setEroare("");
    try {
      const { job_id } = await api.genereazaFisa(pid, model);
      const r = await asteaptaJob<JobStatus & { fisa?: Fisa }>(job_id);
      setFisa(r.fisa ?? null);
      setVeche(false);
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Fișa nu s-a putut face");
    } finally {
      setLucru("");
    }
  }

  return (
    <Pas
      titlu="Pasul 1 · Partenerul"
      sub="Fișa din informații publice: istoric, investiții în ultimul an, cifre financiare raportate și ce merită spus în deschidere. O vezi doar tu."
      dreapta={
        <Buton tip={fisa ? "tertiar" : "secundar"} onClick={cauta} disabled={!!lucru}>
          {fisa ? "↻ Refă fișa" : "🔎 Caută informații publice"}
        </Buton>
      }
    >
      {lucru && <Mesaj>{lucru}</Mesaj>}
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      {veche && <Mesaj ton="atentie">Fișa are peste 30 de zile. O poți reface.</Mesaj>}
      {fisa && (
        <div className="grid gap-3 md:grid-cols-2 text-xs text-slate-700">
          <div>
            <p className="font-semibold text-[#18257f] mb-1">Pe scurt · {fisa.nume_oficial}</p>
            <ul className="list-disc pl-4 space-y-0.5">{fisa.pe_scurt.map((x, i) => <li key={i}>{x}</li>)}</ul>
            <p className="font-semibold text-[#18257f] mt-2 mb-1">Investiții în ultimul an</p>
            {fisa.investitii.length ? (
              <ul className="list-disc pl-4 space-y-0.5">
                {fisa.investitii.map((x, i) => (
                  <li key={i}>
                    {x.text} <span className="text-slate-400">({x.an})</span>{" "}
                    {x.sursa.startsWith("http") && (
                      <a className="text-[#18257f] underline" href={x.sursa} target="_blank" rel="noreferrer">
                        sursa
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-400">nepublicat</p>
            )}
          </div>
          <div>
            <p className="font-semibold text-[#18257f] mb-1">Cifre financiare raportate</p>
            <table className="w-full">
              <tbody>
                {fisa.cifre.map((x, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-0.5">{x.indicator}</td>
                    <td className="tabular-nums">{x.an}</td>
                    <td className="font-semibold">{x.valoare}</td>
                    <td>
                      {x.sursa.startsWith("http") ? (
                        <a className="text-[#18257f] underline" href={x.sursa} target="_blank" rel="noreferrer">
                          sursa
                        </a>
                      ) : (
                        <span className="text-slate-400">{x.sursa}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="font-semibold text-[#18257f] mt-2 mb-1">De spus în deschidere</p>
            <ol className="list-decimal pl-4 space-y-0.5">{fisa.de_spus.map((x, i) => <li key={i}>{x}</li>)}</ol>
            <p className="text-[10.5px] text-slate-400 mt-2">
              Generată pe {fisa.generat_la} · {fisa.model} · {dolari(fisa.cost_usd)}
              {fisa.observatii ? ` · ${fisa.observatii}` : ""}
            </p>
          </div>
        </div>
      )}
    </Pas>
  );
}

function PasAgenda({ sesiune, modifica }: { sesiune: Sesiune; modifica: Modifica }) {
  const [verticale, setVerticale] = useState<{ cheie: string; nume: string }[]>([]);
  const [propuse, setPropuse] = useState<{ titlu: string; motiv: string; sursa: string; bifat: boolean }[]>([]);
  const [lucru, setLucru] = useState(false);
  const [eroare, setEroare] = useState("");
  const [nou, setNou] = useState("");
  const agenda = sesiune.agenda;

  useEffect(() => {
    api.catalog().then((c) => setVerticale(c.verticale)).catch(() => {});
  }, []);

  async function calibreaza() {
    setLucru(true);
    setEroare("");
    try {
      const { job_id } = await api.calibrare({
        partener_id: sesiune.partener.id,
        domeniu: sesiune.setari.domeniu,
        subiect: sesiune.subiect,
        context_titluri: sesiune.context.documente.map((d) => d.nume),
        model: sesiune.setari.model_doc,
      });
      const r = await asteaptaJob<JobStatus & { subiecte?: { titlu: string; motiv: string; sursa: string }[] }>(job_id);
      setPropuse((r.subiecte ?? []).map((x) => ({ ...x, bifat: true })));
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Calibrarea a eșuat");
    } finally {
      setLucru(false);
    }
  }

  function seteaza(a: SubiectAgenda[]) {
    modifica({ agenda: a });
  }

  function adauga(titlu: string, motiv = "") {
    if (!titlu.trim()) return;
    seteaza([...agenda, { id: `t${Date.now().toString(36)}${agenda.length}`, titlu: titlu.trim(), stare: "nou", motiv, adaugat_in_sedinta: false }]);
  }

  function muta(i: number, d: number) {
    const a = [...agenda];
    const j = i + d;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
    seteaza(a);
  }

  return (
    <Pas titlu="Pasul 2 · Domeniul și agenda" sub="Domeniul calibrează subiectele. Agenda se poate schimba și în timpul ședinței, cu comutatorul subiectului curent.">
      <div className="flex flex-wrap items-end gap-3">
        <Camp eticheta="Domeniul de activitate">
          <select className={INPUT} value={sesiune.setari.domeniu} onChange={(e) => modifica({ setari: { domeniu: e.target.value } })}>
            <option value="">— alege —</option>
            {verticale.map((v) => (
              <option key={v.cheie} value={v.cheie}>
                {v.nume}
              </option>
            ))}
          </select>
        </Camp>
        <Camp eticheta="Subiectul ședinței">
          <input className={`${INPUT} min-w-[280px]`} value={sesiune.subiect} onChange={(e) => modifica({ subiect: e.target.value })} />
        </Camp>
        <Buton onClick={calibreaza} disabled={lucru}>
          {lucru ? "Calibrez…" : "🎯 Calibrează discuția"}
        </Buton>
      </div>
      {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
      {propuse.length > 0 && (
        <div className="border border-dashed border-slate-300 rounded-lg p-3 flex flex-col gap-1.5">
          <p className="text-[11px] font-semibold text-slate-600">Subiecte propuse (din standardul CORE, domeniu și fișă)</p>
          {propuse.map((p, i) => (
            <Bifa key={i} checked={p.bifat} onChange={(v) => setPropuse(propuse.map((x, j) => (j === i ? { ...x, bifat: v } : x)))}>
              <b>{p.titlu}</b> <Eticheta>{p.sursa}</Eticheta> <span className="text-slate-500">— {p.motiv}</span>
            </Bifa>
          ))}
          <div>
            <Buton
              mic
              tip="primar"
              onClick={() => {
                const noi = propuse.filter((p) => p.bifat && !agenda.some((a) => a.titlu === p.titlu));
                seteaza([
                  ...agenda,
                  ...noi.map((p, k) => ({ id: `c${Date.now().toString(36)}${k}`, titlu: p.titlu, stare: "nou" as const, motiv: p.motiv, adaugat_in_sedinta: false })),
                ]);
                setPropuse([]);
              }}
            >
              Adaugă bifatele în agendă
            </Buton>
          </div>
        </div>
      )}
      <ol className="flex flex-col gap-1">
        {agenda.map((t, i) => (
          <li key={t.id} className="flex items-center gap-2 bg-[#f7f8fc] rounded-lg px-2 py-1">
            <span className="text-[11px] text-slate-400 w-5 tabular-nums">{i + 1}.</span>
            <input
              className="flex-1 bg-transparent text-xs focus:outline-none"
              value={t.titlu}
              onChange={(e) => seteaza(agenda.map((x) => (x.id === t.id ? { ...x, titlu: e.target.value } : x)))}
            />
            <button type="button" className="text-slate-400 hover:text-[#18257f] text-xs" onClick={() => muta(i, -1)} title="Mai sus">
              ↑
            </button>
            <button type="button" className="text-slate-400 hover:text-[#18257f] text-xs" onClick={() => muta(i, 1)} title="Mai jos">
              ↓
            </button>
            <button type="button" className="text-slate-400 hover:text-red-600 text-xs" onClick={() => seteaza(agenda.filter((x) => x.id !== t.id))} title="Scoate">
              ✕
            </button>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <input
          className={`${INPUT} flex-1`}
          value={nou}
          placeholder="Subiect nou în agendă…"
          onChange={(e) => setNou(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              adauga(nou);
              setNou("");
            }
          }}
        />
        <Buton
          onClick={() => {
            adauga(nou);
            setNou("");
          }}
        >
          + Adaugă
        </Buton>
      </div>
    </Pas>
  );
}

function PasContext({ sesiune, stare, modifica }: { sesiune: Sesiune; stare: StareServicii | null; modifica: Modifica }) {
  const [gasite, setGasite] = useState<DocContext[] | null>(null);
  const [minute, setMinute] = useState<DocContext[] | null>(null);
  const [toti, setToti] = useState(false);
  const [lucru, setLucru] = useState("");
  const [q, setQ] = useState("");
  const alese = sesiune.context.documente;
  const disponibile = stare?.manuale ?? [];
  const moduleManuale = stare?.module_manuale ?? {};

  useEffect(() => {
    let activ = true;
    api
      .minuteContext(sesiune.id)
      .then((r) => activ && setMinute(r.minute))
      .catch((e) => {
        if (!activ) return;
        setMinute([]);
        setLucru(`Minutele anterioare nu s-au putut încărca: ${e instanceof Error ? e.message : "eroare"}`);
      });
    return () => {
      activ = false;
    };
  }, [sesiune.id]);

  async function cauta() {
    setLucru("Caut…");
    try {
      const r = await api.cautaContext(sesiune.id, q);
      setGasite(r.rezultate);
    } catch (e) {
      setLucru(e instanceof Error ? e.message : "Căutarea a eșuat");
      return;
    }
    setLucru("");
  }

  function comuta(d: DocContext, v: boolean) {
    const noi = comutaDoc(alese, d, v);
    if (noi === alese) {
      setLucru(`În context intră cel mult ${MAX_DOCUMENTE_CONTEXT} de documente: scoate unul ca să adaugi altul.`);
      return;
    }
    modifica({ context: noi });
  }

  async function incarca(fisiere: FileList | null) {
    if (!fisiere) return;
    const noi: DocContext[] = [];
    for (const f of Array.from(fisiere)) {
      setLucru(`Încarc ${f.name}…`);
      try {
        const nume = `${Date.now().toString(36)}-${f.name}`;
        const semnat = await api.semneazaContext(sesiune.id, nume, f.size);
        await urca(semnat, f);
        noi.push({ id: `up:${semnat.cale}`, tip: "încărcat", sursa: "incarcat", cale: semnat.cale, nume: f.name });
      } catch (e) {
        setLucru(e instanceof Error ? e.message : "Încărcarea a eșuat");
        return;
      }
    }
    const toate = [...alese, ...noi];
    modifica({ context: toate.slice(0, MAX_DOCUMENTE_CONTEXT) });
    setLucru(
      toate.length > MAX_DOCUMENTE_CONTEXT
        ? `În context intră cel mult ${MAX_DOCUMENTE_CONTEXT} de documente; fișiere rămase pe dinafară: ${toate.length - MAX_DOCUMENTE_CONTEXT}.`
        : ""
    );
  }

  const vizibile = minuteVizibile(minute ?? [], toti);
  const cuAltii = (minute ?? []).filter((d) => !d.acelasi_partener).length;
  const motive = motiveSesiuni(gasite ?? []);
  const alteGasite = gasite ? gasiteAfisate(gasite, minute) : null;

  function bifeazaVizibile() {
    const toate = bifeazaToate(alese, vizibile);
    const ramase = vizibile.filter((d) => !toate.some((x) => x.id === d.id)).length;
    modifica({ context: toate });
    setLucru(ramase ? `În context intră cel mult ${MAX_DOCUMENTE_CONTEXT} de documente; din listă au rămas nebifate: ${ramase}.` : "");
  }

  const propuse = useMemo(() => {
    const t = sesiune.agenda.map((a) => a.titlu.toLowerCase()).join(" ");
    const reguli: [string, RegExp][] = [
      ["achizitii", /achizi|aprovizion|furnizor|recep|purchase|satın/],
      ["vanzari", /vânz|vanz|client|ofert|factur|sales|satış/],
      ["depozit", /depozit|stoc|gestiun|transfer|inventar|lot|warehouse|depo/],
      ["mijloace-fixe", /mijloac|amortiz|capex|fixed/],
      ["financiar", /trezor|plăț|plat|încas|banc|cash|financ/],
      ["contabilitate", /contab|balanț|tva|fiscal|accounting/],
    ];
    const r = reguli.filter(([, re]) => re.test(t)).map(([k]) => k);
    return r.length ? ["general", ...r] : [];
  }, [sesiune.agenda]);

  const modAles = sesiune.setari.module_manuale.length ? sesiune.setari.module_manuale : propuse;

  return (
    <Pas
      titlu="Pasul 3 · Context din baza de date"
      sub="Bifează minutele anterioare și documentele care intră în context: asistentul le folosește la corelări, în discuție și la minută. Nimic nu intră automat. Poți căuta și în Repository sau adăuga fișiere (.docx, .pdf, .xlsx, .txt)."
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-600">Minutele făcute cu asistentul</p>
          <div className="flex flex-wrap items-center gap-3">
            {cuAltii > 0 && (
              <Bifa checked={toti} onChange={setToti}>
                și cele cu alți parteneri ({cuAltii})
              </Bifa>
            )}
            {vizibile.length > 1 && (
              <Buton mic tip="tertiar" onClick={bifeazaVizibile}>
                Bifează toate
              </Buton>
            )}
          </div>
        </div>
        {minute === null ? (
          <p className="text-xs text-slate-500">Se încarcă…</p>
        ) : vizibile.length === 0 ? (
          <p className="text-xs text-slate-500">
            {cuAltii
              ? `Nicio ședință anterioară cu ${sesiune.partener.nume}. Le vezi pe celelalte cu „și cele cu alți parteneri”.`
              : "Nicio ședință anterioară încă."}
          </p>
        ) : (
          <div className="flex flex-col gap-1 max-h-72 overflow-auto border border-slate-100 rounded-lg p-2">
            {vizibile.map((d) => (
              <Bifa key={d.id} checked={alese.some((x) => x.id === d.id)} onChange={(v) => comuta(d, v)}>
                <span title={d.minute ? "Intră minuta generată din ședința aceea." : "Fără minută generată: intră notițele și transcrierea."}>
                  <Eticheta ton={d.minute ? "verde" : "gri"}>{d.minute ? "minută" : ETICHETA_FARA_MINUTA[d.stare ?? ""] ?? "transcriere"}</Eticheta>
                </span>{" "}
                <b>{d.nume}</b>
                {motive.get(d.id) && <span className="text-slate-500"> — {motive.get(d.id)}</span>}
              </Bifa>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className={`${INPUT} min-w-[240px]`} placeholder="cuvinte în plus (opțional)" value={q} onChange={(e) => setQ(e.target.value)} />
        <Buton onClick={cauta}>🔎 Caută în baza de date</Buton>
        <label className="bg-[#eef0f8] text-[#18257f] hover:bg-[#e2e5f5] px-3 py-1.5 text-xs rounded-lg font-semibold cursor-pointer">
          ⬆ Adaugă fișiere
          <input type="file" multiple accept=".docx,.pdf,.xlsx,.txt,.md,.vtt" className="hidden" onChange={(e) => incarca(e.target.files)} />
        </label>
      </div>
      {lucru && <Mesaj>{lucru}</Mesaj>}
      {alteGasite && (
        <div className="flex flex-col gap-1 max-h-72 overflow-auto border border-slate-100 rounded-lg p-2">
          {alteGasite.length === 0 && (
            <p className="text-xs text-slate-500">
              {gasite?.length ? "Ce s-a găsit e deja în lista de minute de mai sus." : "N-am găsit nimic după partener și subiect."}
            </p>
          )}
          {alteGasite.map((d) => (
            <Bifa key={d.id} checked={alese.some((x) => x.id === d.id)} onChange={(v) => comuta(d, v)}>
              <Eticheta ton="albastru">{d.tip}</Eticheta> <b>{d.nume}</b> <span className="text-slate-500">— {d.motiv}</span>
            </Bifa>
          ))}
        </div>
      )}
      {alese.length > 0 && (
        <div className="text-xs flex flex-col gap-1">
          <p className="font-semibold text-slate-600">Intră în context ({alese.length}):</p>
          <div className="flex flex-wrap gap-1.5">
            {alese.map((d) => (
              <span key={d.id} className="inline-flex items-center gap-1 bg-[#eef0f8] text-[#18257f] rounded-lg px-2 py-0.5">
                {d.nume}
                <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => comuta(d, false)}>
                  ✕
                </button>
              </span>
            ))}
          </div>
          <p className="text-[10.5px] text-slate-400">
            În context încap cam 90.000 de caractere, împărțite egal între documente; unul mai lung se scurtează, cu începutul și sfârșitul
            păstrate.
          </p>
        </div>
      )}
      <div className="border-t border-slate-100 pt-3 flex flex-col gap-2">
        <Bifa checked={sesiune.setari.manuale} onChange={(v) => modifica({ setari: { manuale: v, module_manuale: v ? modAles : [] } })} disabled={!disponibile.length}>
          <b>Manuale Charisma CORE</b> — asistentul răspunde din manual când e o chestiune Charisma (la schimbarea subiectului sau când întrebi).
          {!disponibile.length && " Manualele nu sunt încă pe server."}
        </Bifa>
        {sesiune.setari.manuale && (
          <div className="flex flex-wrap gap-1.5 pl-5">
            {Object.entries(moduleManuale).map(([k, nume]) => {
              const on = sesiune.setari.module_manuale.includes(k);
              const ok = disponibile.includes(k);
              return (
                <button
                  key={k}
                  type="button"
                  disabled={!ok}
                  onClick={() =>
                    modifica({
                      setari: {
                        module_manuale: on ? sesiune.setari.module_manuale.filter((x) => x !== k) : [...sesiune.setari.module_manuale, k],
                      },
                    })
                  }
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                    on ? "bg-[#18257f] text-white border-[#18257f]" : "bg-white text-slate-600 border-slate-200"
                  } disabled:opacity-40`}
                >
                  {nume}
                  {propuse.includes(k) && !on ? " ★" : ""}
                </button>
              );
            })}
            <span className="text-[10.5px] text-slate-400 self-center">★ propus după agendă</span>
          </div>
        )}
      </div>
    </Pas>
  );
}

function PasSedinta({ sesiune, modifica }: { sesiune: Sesiune; modifica: Modifica }) {
  const st = sesiune.setari;
  const [p, setP] = useState({ nume: "", org: "", rol: "" });
  return (
    <Pas titlu="Pasul 4 · Ședința" sub="Limba de start, traducerea live și participanții cunoscuți. Cele trei limbi rămân disponibile oricând în ședință.">
      <div className="flex flex-wrap items-end gap-4">
        <Camp eticheta="Limba transcrierii la start">
          <Comutator<Limba> value={st.limba_start} optiuni={LIMBI.map((l) => [l, NUME_LIMBA[l]])} onChange={(v) => modifica({ setari: { limba_start: v } })} />
        </Camp>
        <Camp eticheta="Traducerea live">
          <select className={INPUT} value={st.traducere} onChange={(e) => modifica({ setari: { traducere: e.target.value as Limba | "" } })}>
            {LIMBI.map((l) => (
              <option key={l} value={l}>
                {NUME_LIMBA[l]}
              </option>
            ))}
            <option value="">Fără traducere</option>
          </select>
        </Camp>
        <Camp eticheta="Limba întrebărilor propuse">
          <select className={INPUT} value={st.limba_intrebari} onChange={(e) => modifica({ setari: { limba_intrebari: e.target.value as Limba } })}>
            {LIMBI.map((l) => (
              <option key={l} value={l}>
                {NUME_LIMBA[l]}
              </option>
            ))}
          </select>
        </Camp>
      </div>
      <div>
        <p className="text-[11px] font-semibold text-slate-600 mb-1">Participanții cunoscuți (devin sugestii de nume în lista de vorbitori)</p>
        <div className="flex flex-col gap-1">
          {st.participanti.map((x, i) => (
            <div key={i} className="flex items-center gap-2 text-xs bg-[#f7f8fc] rounded-lg px-2 py-1">
              <b>{x.nume}</b>
              <span className="text-slate-500">{x.org}</span>
              <span className="text-slate-400">{x.rol}</span>
              <button
                type="button"
                className="ml-auto text-slate-400 hover:text-red-600"
                onClick={() => modifica({ setari: { participanti: st.participanti.filter((_, j) => j !== i) } })}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 mt-1.5">
          <input className={INPUT} placeholder="Nume" value={p.nume} onChange={(e) => setP({ ...p, nume: e.target.value })} />
          <input className={INPUT} placeholder="Organizația" value={p.org} onChange={(e) => setP({ ...p, org: e.target.value })} />
          <input className={INPUT} placeholder="Rolul" value={p.rol} onChange={(e) => setP({ ...p, rol: e.target.value })} />
          <Buton
            onClick={() => {
              if (!p.nume.trim()) return;
              modifica({ setari: { participanti: [...st.participanti, p] } });
              setP({ nume: "", org: "", rol: "" });
            }}
          >
            + Participant
          </Buton>
        </div>
      </div>
    </Pas>
  );
}

function PasTranscriere({ setari, modifica }: { setari: Setari; modifica: Modifica }) {
  const [text, setText] = useState(setari.glosar.join("\n"));
  return (
    <Pas titlu="Pasul 5 · Transcrierea" sub="Glosarul ajută motorul la nume și termeni (Charisma, numele oamenilor, ale produselor). Se ține la partener și crește de la o ședință la alta.">
      <textarea
        rows={3}
        className={`${INPUT} w-full`}
        value={text}
        placeholder={"Charisma\nDirim\nCAPEX\nsatın alma onayı"}
        onChange={(e) => setText(e.target.value)}
        onBlur={() =>
          modifica({
            setari: {
              glosar: text
                .split(/[\n,;]+/)
                .map((x) => x.trim())
                .filter(Boolean),
            },
          })
        }
      />
      <div className="flex flex-col gap-1.5">
        <Bifa checked disabled onChange={() => {}}>
          Cuvintele de care motorul nu e sigur sunt mereu subliniate; un clic le redă din înregistrare.
        </Bifa>
        <Bifa checked={setari.verificare_sens} onChange={(v) => modifica({ setari: { verificare_sens: v } })}>
          La final, Claude verifică sensul transcrierii și marchează locurile suspecte [DEDUCȚIE].
        </Bifa>
        <Bifa checked={!!setari.detectie_final_fraza} onChange={(v) => modifica({ setari: { detectie_final_fraza: v } })}>
          Detecția sfârșitului de frază: textul final apare mai repede, dar Soniox separă vorbitorii mai slab. Oprită
          implicit; textul provizoriu apare oricum imediat.
        </Bifa>
        <Bifa checked={false} disabled onChange={() => {}}>
          A doua transcriere, cu alt motor <Eticheta>task separat</Eticheta>
        </Bifa>
      </div>
    </Pas>
  );
}

function PasModel({ setari, modifica }: { setari: Setari; modifica: Modifica }) {
  const live = COST_ORA[setari.model_live] ?? [7, 10];
  const doc = setari.model_doc === "claude-fable-5-2" ? [3, 5] : [1.5, 3];
  const est = [live[0] * 0.75 + doc[0], live[1] * 0.75 + doc[1]];
  return (
    <Pas titlu="Pasul 6 · Modelul Claude" sub="Două alegeri: modelul din ședință (corelări și discuție) și modelul pentru fișă și minută. Opus în ședință + Fable pentru minută = varianta „Combinat”.">
      <div className="flex flex-wrap items-end gap-4">
        <Camp eticheta="În ședință">
          <select className={INPUT} value={setari.model_live} onChange={(e) => modifica({ setari: { model_live: e.target.value } })}>
            <option value="claude-opus-5-5">Claude Opus 5.5</option>
            <option value="claude-fable-5-2">Claude Fable 5.2</option>
          </select>
        </Camp>
        <Camp eticheta="Pentru fișă și minută">
          <select className={INPUT} value={setari.model_doc} onChange={(e) => modifica({ setari: { model_doc: e.target.value } })}>
            <option value="claude-opus-5-5">Claude Opus 5.5</option>
            <option value="claude-fable-5-2">Claude Fable 5.2</option>
          </select>
        </Camp>
        <Camp eticheta="Limita de cost pe ședință ($)">
          <input
            type="number"
            min={0}
            step={1}
            className={`${INPUT} w-24`}
            value={setari.limita_usd}
            onChange={(e) => modifica({ setari: { limita_usd: Number(e.target.value) } })}
          />
        </Camp>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-slate-500">
            <th className="py-1 font-medium">Model</th>
            <th className="font-medium">Viteză</th>
            <th className="font-medium">Calitate</th>
            <th className="font-medium">Preț (intrare / ieșire, la milion de tokeni)</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-slate-100">
            <td className="py-1">Claude Opus 5.5</td>
            <td>mai rapid</td>
            <td>foarte bună</td>
            <td>4 $ / 20 $</td>
          </tr>
          <tr className="border-t border-slate-100">
            <td className="py-1">Claude Fable 5.2</td>
            <td>mai lent</td>
            <td>cea mai bună</td>
            <td>8 $ / 40 $</td>
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-slate-600">
        Estimare pentru o ședință de 1,5 ore cu alegerile de acum: <b>~{est[0].toFixed(0)}–{est[1].toFixed(0)} $</b> Claude, plus ~0,30 $
        Soniox. Costul real apare live în antetul ședinței; peste limită, corelările se opresc.
      </p>
      <Bifa checked={setari.sugestii_agenda} onChange={(v) => modifica({ setari: { sugestii_agenda: v } })}>
        Asistentul poate sugera că discuția a trecut la alt subiect din agendă sau la ceva ce nu e în agendă.
      </Bifa>
      <Bifa checked={setari.asistent_activ !== false} onChange={(v) => modifica({ setari: { asistent_activ: v } })}>
        <b>Asistentul în ședință</b> (corelări, prezentări, sugestii). Debifat = doar transcriere și traducere, fără cost
        Claude în timpul ședinței, de exemplu pentru un test de traducere. Se poate porni și opri și din antetul ședinței.
      </Bifa>
    </Pas>
  );
}

const ACORD: Record<string, string> = {
  ro: "Înainte să începem: sunteți de acord să înregistrăm ședința, ca să putem face minuta? Înregistrarea rămâne la noi și se poate șterge.",
  en: "Before we start: do you agree that we record this meeting so we can write the minutes? The recording stays with us and can be deleted.",
  tr: "Başlamadan önce: toplantı tutanağını hazırlayabilmemiz için toplantıyı kaydetmemize izin veriyor musunuz? Kayıt bizde kalır ve silinebilir.",
};

function PasPornire({
  sesiune,
  stare,
  inainte,
  onPornesteLive,
  onSesiune,
  onReda,
  onDirect,
}: {
  sesiune: Sesiune;
  stare: StareServicii | null;
  inainte: () => Promise<void>;
  onPornesteLive: Props["onPornesteLive"];
  onSesiune: Props["onSesiune"];
  onReda: Props["onReda"];
  onDirect: Props["onDirect"];
}) {
  const [sursa, setSursa] = useState<"live" | "fisier">(sesiune.stare === "transcrisa" ? "fisier" : "live");
  const [surse, setSurse] = useState(sesiune.setari.surse);
  const [lucru, setLucru] = useState("");
  const [eroare, setEroare] = useState("");
  const fisierRef = useRef<HTMLInputElement>(null);
  const sonioxOk = !!stare?.soniox.ok;

  async function pornesteLive() {
    setEroare("");
    setLucru("Pornesc sunetul… alege „Tot ecranul” sau fila ședinței și bifează sunetul.");
    const captura = new Captura();
    try {
      // întâi sunetul: browserul cere gestul utilizatorului pentru partajare
      const rezultat = await captura.porneste(surse);
      await inainte();
      const s = await api.porneste(sesiune.id, "live", true);
      onPornesteLive(s, captura, rezultat);
    } catch (e) {
      await captura.opreste();
      setEroare(e instanceof Error ? e.message : "Ședința nu a pornit");
      setLucru("");
    }
  }

  async function incarcaInregistrare(f: File | undefined) {
    if (!f) return;
    setEroare("");
    try {
      await inainte();
      let corp: Blob = f;
      const vtt = esteVtt(f);
      if (!vtt) {
        setLucru(`Extrag sunetul din ${f.name} (${mb(f.size)})…`);
        corp = await convertesteLaOpus(f, (p) => setLucru(`Extrag sunetul din ${f.name}… ${Math.round(p * 100)}%`));
        if (corp.size > MAX_FISIER_CONVERTIT) throw new Error(`Sunetul convertit are ${mb(corp.size)} — peste 50 MB. Împarte înregistrarea.`);
      }
      setLucru("Încarc în Storage…");
      const semnat = await api.semneazaInregistrare(sesiune.id, f.name, corp.size, vtt ? "vtt" : "audio");
      await urca(semnat, corp, vtt ? "text/vtt" : "audio/webm");
      setLucru(vtt ? "Citesc VTT-ul…" : "Transcriu înregistrarea cu Soniox… (1–3 minute la o oră de ședință)");
      const { job_id } = await api.proceseazaInregistrare(sesiune.id, vtt ? "vtt" : "audio", corp.size);
      await asteaptaJob(job_id);
      onSesiune(await api.sesiune(sesiune.id));
      setLucru("");
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Înregistrarea nu s-a putut procesa");
      setLucru("");
    }
  }

  if (sesiune.stare === "transcrisa") {
    return (
      <Pas titlu="Înregistrarea e transcrisă" sub={`${sesiune.durata_ms ? hms(sesiune.durata_ms) : ""} · sursa: ${sesiune.sursa === "vtt" ? "VTT Teams" : "fișier audio/video"}. Acum o poți reda ca în ședință (corelările apar pe parcurs) sau poți trece direct la minută.`}>
        <div className="flex flex-wrap gap-2">
          <Buton tip="primar" onClick={() => onReda(sesiune)}>
            ▶ Redă ca în ședință
          </Buton>
          <Buton onClick={() => onDirect(sesiune)}>Sari la „După ședință” →</Buton>
        </div>
      </Pas>
    );
  }

  return (
    <Pas titlu="Pornirea" sub="Sursa ședinței: live (microfon + ședința online) sau o înregistrare existentă, ca să compari cu minuta făcută din VTT.">
      <Comutator<"live" | "fisier">
        value={sursa}
        optiuni={[
          ["live", "🎙️ Ședință live"],
          ["fisier", "📁 Înregistrare existentă"],
        ]}
        onChange={setSursa}
      />
      {sursa === "live" ? (
        <>
          <div className="flex flex-wrap gap-4">
            <Bifa checked={surse.microfon} onChange={(v) => setSurse({ ...surse, microfon: v })}>
              Microfonul (sala, tu)
            </Bifa>
            <Bifa checked={surse.online} onChange={(v) => setSurse({ ...surse, online: v })}>
              Sunetul ședinței online (Teams/Zoom) — „Tot ecranul” + bifa de sunet
            </Bifa>
          </div>
          <Mesaj ton="atentie">În ședințele online folosește căști: altfel microfonul prinde și difuzoarele, iar vocile se dublează.</Mesaj>
          <div className="bg-[#f7f8fc] rounded-lg p-3 text-xs text-slate-700 flex flex-col gap-1">
            <p className="font-semibold text-[#18257f]">Întreabă participanții, înainte de pornire:</p>
            <p>🇷🇴 {ACORD.ro}</p>
            <p>🇬🇧 {ACORD.en}</p>
            <p>🇹🇷 {ACORD.tr}</p>
          </div>
          {!sonioxOk && <Mesaj ton="eroare">Transcrierea nu e disponibilă: {stare?.soniox.mesaj ?? "se verifică…"}</Mesaj>}
          {lucru && <Mesaj>{lucru}</Mesaj>}
          {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
          <button
            type="button"
            onClick={pornesteLive}
            disabled={!!lucru || !sonioxOk || (!surse.microfon && !surse.online)}
            className="w-full text-white py-2.5 rounded-lg text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed bg-[#18257f] hover:bg-[#131e66]"
          >
            🎙️ Am acordul participanților — pornește înregistrarea
          </button>
          <p className="text-[11px] text-slate-500">Pornirea înregistrării înseamnă că acordul a fost primit; ora lui se salvează la ședință.</p>
        </>
      ) : (
        <>
          <p className="text-xs text-slate-600 leading-relaxed">
            Încarcă înregistrarea ședinței (Teams .mp4, .m4a, .mp3, .wav, .webm) sau transcrierea Teams (.vtt). Sunetul se
            extrage în browser și se transcrie cu Soniox; apoi îl poți reda ca live sau poți genera direct minuta, ca s-o
            compari cu cea făcută din VTT.
          </p>
          {!sonioxOk && <Mesaj ton="atentie">Fără Soniox merge doar VTT-ul: {stare?.soniox.mesaj ?? ""}</Mesaj>}
          {lucru && <Mesaj>{lucru}</Mesaj>}
          {eroare && <Mesaj ton="eroare">{eroare}</Mesaj>}
          <div>
            <Buton tip="primar" onClick={() => fisierRef.current?.click()} disabled={!!lucru}>
              ⬆ Alege înregistrarea
            </Buton>
            <input
              ref={fisierRef}
              type="file"
              accept=".mp4,.m4a,.mp3,.wav,.webm,.ogg,.opus,.aac,.flac,.mov,.vtt"
              className="hidden"
              onChange={(e) => incarcaInregistrare(e.target.files?.[0])}
            />
          </div>
        </>
      )}
    </Pas>
  );
}
