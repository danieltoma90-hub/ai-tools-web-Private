"use client";
// În ședință: sunetul merge la Soniox (transcriere + traducere live), înregistrarea urcă pe
// bucăți în Storage, iar la ~10 s pagina trimite frazele noi și schimbările ei la server și
// primește în același răspuns cardurile și răspunsurile asistentului. Același ecran redă și o
// înregistrare încărcată („ca în ședință”), cu frazele transcrise deja.
// Invitații (PanouInvitati) intră fără cont, cu linkul ședinței, și văd doar traducerea, fiecare în
// limba lui: firele lor le ține FireInvitati, cu câte un flux Soniox pentru fiecare limbă cerută în
// afară de a gazdei.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, urca } from "@/lib/asistent/api";
import { Captura, Redare, type RezultatCaptare } from "@/lib/asistent/audio";
import { FireInvitati, type FluxInvitati } from "@/lib/asistent/invitati";
import { Asamblor, Niveluri, sugestieLimba } from "@/lib/asistent/segmente";
import { FluxTranscriere, type CheieSoniox, type StareFlux } from "@/lib/asistent/soniox";
import {
  LIMBI,
  NUME_LIMBA,
  hms,
  idNou,
  type Card,
  type Discutie,
  type Eveniment,
  type Invitat,
  type ItemMinuta,
  type Limba,
  type LinkInvitati,
  type Segment,
  type Sesiune,
  type StareInvitati,
  type StareServicii,
  type SubiectAgenda,
  type SugestieSubiect,
  type TipMinuta,
  type Vorbitor,
} from "@/lib/asistent/tipuri";
import PanouAsistent, { type Fila } from "./PanouAsistent";
import PanouInvitati from "./PanouInvitati";
import Transcriere from "./Transcriere";
import { Buton, Comutator, INPUT, Mesaj, dolari } from "./ui";

type Props = {
  sesiune: Sesiune;
  captura: Captura | null;
  rezultatCaptura: RezultatCaptare | null;
  mod: "live" | "reda";
  segmenteRedare?: Segment[];
  stare: StareServicii | null;
  numeUtilizator: string;
  intrebariRapide: string[];
  onIncheiat: (jobId: string) => void;
  /** Ședința a trecut în ciornă (oprită pentru moment) sau a continuat. */
  onStare: (stare: "live" | "ciorna") => void;
  /** Înapoi la lista ședințelor (din ciornă). */
  onInapoi: () => void;
};

const SINCRONIZARE_MS = 10_000;
const SINCRONIZARE_CIORNA_MS = 60_000;
// 2 ore de Opus la ~32 kbit/s ≈ 29 MB: sub 50 MB pe fișier și sub 300 de minute la Soniox.
const ROTIRE_MS = 2 * 60 * 60 * 1000;

function urmatorulCod(coduri: Iterable<string>): string {
  let max = 0;
  for (const c of coduri) {
    const m = /^V(\d+)$/.exec(c);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `V${max + 1}`;
}

export default function Sedinta(p: Props) {
  const s0 = p.sesiune;
  const sid = s0.id;
  const [segmente, setSegmente] = useState<Segment[]>(s0.segmente);
  const [deschis, setDeschis] = useState<Segment | null>(null);
  const [provizoriu, setProvizoriu] = useState({ text: "", cod: "" });
  const [carduri, setCarduri] = useState<Card[]>(s0.carduri);
  const [discutie, setDiscutie] = useState<Discutie[]>(s0.discutie);
  const [vorbitoriServer, setVorbitoriServer] = useState<Vorbitor[]>(s0.vorbitori_lista);
  const [agenda, setAgenda] = useState<SubiectAgenda[]>(s0.agenda);
  const [treceri, setTreceri] = useState(s0.treceri);
  const [pentruMinuta, setPentruMinuta] = useState<ItemMinuta[]>(s0.pentru_minuta);
  const [sugestie, setSugestie] = useState<SugestieSubiect | null>(s0.sugestie_subiect);
  const [scanare, setScanare] = useState({ in_curs: false, eroare: s0.scanare.eroare, n: s0.scanare.n });
  const [cost, setCost] = useState(s0.cost_public);
  const [limba, setLimba] = useState<Limba>(s0.setari.limba_start);
  // VTT-ul Teams nu are traducere: coloana a doua ar rămâne goală
  const [traducere, setTraducere] = useState<string>(s0.sursa === "vtt" ? "" : s0.setari.traducere);
  const [limita, setLimita] = useState(s0.setari.limita_usd);
  const [stareFlux, setStareFlux] = useState<{ stare: StareFlux | "redare"; mesaj?: string }>({
    stare: p.mod === "reda" ? "redare" : p.captura ? "conectare" : "oprit",
  });
  const [avertizari, setAvertizari] = useState<string[]>(p.rezultatCaptura?.avertizari ?? []);
  const [ceas, setCeas] = useState(s0.durata_ms);
  const [pauza, setPauza] = useState(false);
  const [fila, setFila] = useState<Fila>("corelari");
  const [focus, setFocus] = useState<number | null>(null);
  const [evidentiat, setEvidentiat] = useState<string | null>(null);
  const [server, setServer] = useState("");
  const [niveluri, setNiveluri] = useState({ mic: 0, online: 0 });
  const [surseActive, setSurseActive] = useState(p.rezultatCaptura ?? { microfon: false, online: false, avertizari: [] });
  const [incheiere, setIncheiere] = useState("");
  const [viteza, setViteza] = useState(4);
  const [redareGata, setRedareGata] = useState(false);
  const [editeazaAgenda, setEditeazaAgenda] = useState(false);
  const [subiectNou, setSubiectNou] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [areCaptura, setAreCaptura] = useState(!!p.captura);
  const [reiau, setReiau] = useState(false);
  /** Ciorna: ședința oprită pentru moment (o pauză lungă), de unde se continuă sau se finalizează. */
  const [ciorna, setCiorna] = useState(s0.stare === "ciorna");
  const [opresc, setOpresc] = useState("");
  const [eroareCiorna, setEroareCiorna] = useState("");
  const [link, setLink] = useState<LinkInvitati | null>(s0.link ?? null);
  const [invitati, setInvitati] = useState<Invitat[]>([]);
  const [fluxuriInvitati, setFluxuriInvitati] = useState<FluxInvitati[]>([]);
  const [panouInvitati, setPanouInvitati] = useState(false);

  const r = useRef({
    t0: 0,
    baza: s0.durata_ms,
    ceasAudio: s0.durata_ms,
    ack: s0.segmente.reduce((m, x) => Math.max(m, x.n), 0),
    ver: s0.ver,
    evenimente: [] as Eveniment[],
    inZbor: false,
    captura: p.captura,
    flux: null as FluxTranscriere | null,
    asamblor: null as Asamblor | null,
    niveluri: new Niveluri(),
    rulari: [...s0.audio.rulari] as { r: number; start_ms: number }[],
    rulare: { r: 0, parte: 0, start: 0, bucati: [] as Blob[] },
    upload: Promise.resolve() as Promise<void>,
    segmente: [...s0.segmente] as Segment[],
    coduri: new Set<string>([...s0.vorbitori_lista.map((v) => v.cod), ...s0.segmente.map((x) => x.v)]),
    subiectCurent: s0.agenda.find((t) => t.stare === "curent")?.id ?? "",
    redareIndex: 0,
    virtual: 0,
    sugestieRespinsa: "",
    ultimNivel: 0,
    cheie: null as CheieSoniox | null,
    oprit: false,
    pornit: false,
    /** Traducerile sosite după ce fraza a plecat la server: se trimit ca evenimente „traducere”. */
    traduceriDeTrimis: new Map<number, string>(),
    /** Limba traducerii, pentru asamblor (care rulează în afara randării). */
    tinta: s0.sursa === "vtt" ? "" : (s0.setari.traducere as string),
    rotire: null as ReturnType<typeof setTimeout> | null,
    /** Firele invitaților (doar traducerea, fiecare în limba lui). */
    fi: null as FireInvitati | null,
    linkDeschis: !!s0.link,
    /** Limba vorbită acum, pentru fluxurile invitaților (care rulează în afara randării). */
    limbaVorbita: s0.setari.limba_start as string,
    /** Pauza, ținută aici ca un al doilea clic să vadă starea înainte de randare. */
    inPauza: false,
    /** Pauza, reluarea sau oprirea pentru moment e în curs (pauza așteaptă ca Soniox să încheie fraza). */
    comutare: false,
    /** O pornire în curs (prima, „Reia” sau „Continuă”): oprirea și finalizarea o așteaptă, ca nimic
     *  să nu pornească după ele. Nu se respinge niciodată. */
    pornire: null as Promise<void> | null,
    /** Secundele Soniox ale fluxurilor deja închise (de dinainte de o reîncărcare sau de o ciornă):
     *  serverul păstrează maximul primit, deci fluxurile noi numără în continuarea lor. */
    soniox: {
      live: s0.cost?.soniox_live_s ?? 0,
      traducere: s0.cost?.soniox_traducere_s ?? 0,
      invitati: s0.cost?.soniox_invitati_s ?? 0,
    },
    /** Ciorna, pentru sincronizarea periodică (care rulează în afara randării). */
    ciorna: s0.stare === "ciorna",
    ultimaSincronizare: 0,
  });
  // reluarea înregistrării la fiecare 2 ore (vezi ROTIRE_MS); funcția e definită mai jos
  const rulareNoua = useRef<() => void>(() => {});
  const [asistentActiv, setAsistentActiv] = useState(s0.setari.asistent_activ !== false);

  const timp = useCallback(() => {
    const x = r.current;
    if (p.mod === "reda") return x.virtual;
    return x.t0 ? x.baza + (performance.now() - x.t0) : x.baza;
  }, [p.mod]);

  const vorbitori = useMemo(() => {
    const st = new Map<string, { n: number; prima: number }>();
    for (const x of segmente) {
      const d = st.get(x.v) ?? { n: 0, prima: x.start };
      d.n++;
      d.prima = Math.min(d.prima, x.start);
      st.set(x.v, d);
    }
    const lista = vorbitoriServer.map((v) => ({ ...v, n: Math.max(v.n, st.get(v.cod)?.n ?? 0) }));
    st.forEach((d, cod) => {
      if (!lista.some((v) => v.cod === cod)) {
        lista.push({ cod, nume: "", cum: "", org: "", sugestie: null, unit_cu: null, unire_propusa: null, ver: 0, n: d.n, prima_ms: d.prima, sursa: "" });
      }
    });
    return lista.sort((a, b) => parseInt(a.cod.slice(1), 10) - parseInt(b.cod.slice(1), 10));
  }, [vorbitoriServer, segmente]);

  const nume = useMemo(() => {
    const n: Record<string, string> = {};
    for (const v of vorbitori) if (v.nume) n[v.cod] = v.nume;
    for (const v of vorbitori) if (v.unit_cu && n[v.unit_cu]) n[v.cod] = n[v.unit_cu];
    return n;
  }, [vorbitori]);

  // ── sincronizarea cu serverul ────────────────────────────────────────────
  const sincronizeaza = useCallback(async () => {
    const x = r.current;
    if (x.inZbor) return;
    x.inZbor = true;
    x.ultimaSincronizare = performance.now();
    const ev = x.evenimente.splice(0);
    // traducerile întârziate ale frazelor pe care serverul le are deja; celelalte pleacă odată cu fraza
    for (const [n, trad] of x.traduceriDeTrimis) {
      if (n <= x.ack) {
        ev.push({ id: idNou(), tip: "traducere", n, trad });
        x.traduceriDeTrimis.delete(n);
      }
    }
    const deTrimis = x.segmente.filter((s) => s.n > x.ack).slice(0, 300);
    try {
      const raspuns = await api.live(sid, {
        segmente: deTrimis,
        evenimente: ev,
        ver: x.ver,
        timp_ms: Math.round(timp()),
        soniox_s: {
          live: x.soniox.live + (x.flux?.secundeLive ?? 0),
          traducere: x.soniox.traducere + (x.flux?.secundeTraducere ?? 0),
          invitati: x.soniox.invitati + (x.fi?.secunde() ?? 0),
        },
      });
      x.ack = raspuns.ack;
      x.ver = raspuns.ver;
      setServer("");
      if (raspuns.carduri.length) {
        setCarduri((v) => {
          const m = new Map(v.map((c) => [c.id, c]));
          raspuns.carduri.forEach((c) => m.set(c.id, c));
          return [...m.values()];
        });
        if (raspuns.carduri.some((c) => c.tip !== "sistem")) setToast("Asistentul are ceva nou");
      }
      if (raspuns.discutie.length) {
        setDiscutie((v) => {
          const m = new Map(v.map((d) => [d.id, d]));
          raspuns.discutie.forEach((d) => m.set(d.id, d));
          return [...m.values()];
        });
      }
      if (raspuns.vorbitori) setVorbitoriServer(raspuns.vorbitori);
      const asteapta = x.evenimente.length > 0;
      if (!asteapta) {
        setAgenda(raspuns.agenda);
        if (raspuns.pentru_minuta) setPentruMinuta(raspuns.pentru_minuta);
      }
      setSugestie(raspuns.sugestie_subiect && raspuns.sugestie_subiect.id !== x.sugestieRespinsa ? raspuns.sugestie_subiect : null);
      setScanare(raspuns.scanare);
      setCost(raspuns.cost);
    } catch (e) {
      x.evenimente.unshift(...ev);
      setServer(e instanceof Error ? e.message : "Serverul nu răspunde");
    } finally {
      x.inZbor = false;
    }
  }, [sid, timp]);

  const programata = useRef<ReturnType<typeof setTimeout> | null>(null);
  const curand = useCallback(() => {
    if (programata.current) clearTimeout(programata.current);
    programata.current = setTimeout(() => void sincronizeaza(), 400);
  }, [sincronizeaza]);

  const eveniment = useCallback(
    (tip: string, date: Record<string, unknown> = {}) => {
      r.current.evenimente.push({ id: idNou(), tip, ms: Math.round(timp()), ...date });
      curand();
    },
    [timp, curand]
  );

  /** Ultimele fraze și schimbări, înainte de oprire sau de finalizare (cel mult 4 încercări). */
  const trimiteTot = useCallback(async () => {
    const x = r.current;
    for (let i = 0; i < 4 && (x.segmente.some((s) => s.n > x.ack) || x.evenimente.length || x.traduceriDeTrimis.size); i++) {
      while (x.inZbor) await new Promise((ok) => setTimeout(ok, 200));
      await sincronizeaza();
    }
  }, [sincronizeaza]);

  /** Fluxurile oprite își lasă secundele în bază: cele pornite după ele numără mai departe. */
  const lasaFluxurile = useCallback(() => {
    const x = r.current;
    x.soniox.live += x.flux?.secundeLive ?? 0;
    x.soniox.traducere += x.flux?.secundeTraducere ?? 0;
    x.soniox.invitati += x.fi?.secunde() ?? 0;
    x.flux = null;
    x.fi = null;
  }, []);

  /** Ține minte o pornire în curs, ca oprirea pentru moment și finalizarea s-o aștepte. */
  const urmareste = useCallback((pornire: Promise<unknown>) => {
    const x = r.current;
    const gata = pornire.then(
      () => {},
      () => {}
    );
    x.pornire = gata;
    void gata.then(() => {
      if (x.pornire === gata) x.pornire = null;
    });
  }, []);

  // ── pornirea motorului (live) sau a redării ──────────────────────────────
  const adaugaSegment = useCallback(
    (seg: Segment) => {
      const x = r.current;
      x.segmente.push(seg);
      x.coduri.add(seg.v);
      setSegmente([...x.segmente]);
      setDeschis(x.asamblor?.deschis() ?? null);
    },
    []
  );

  const pornesteRulare = useCallback(() => {
    const x = r.current;
    // în pauză nu se înregistrează (nici când motorul termină de pornit după ce s-a apăsat Pauză,
    // nici la rotirea de 2 ore), iar o înregistrare pornită nu se dublează
    if (!x.captura || x.inPauza || x.captura.inregistreaza) return;
    const nr = Math.max(0, ...x.rulari.map((y) => y.r)) + 1;
    x.rulare = { r: nr, parte: 0, start: Math.round(x.ceasAudio), bucati: [] };
    x.rulari.push({ r: nr, start_ms: x.rulare.start });
    const rulare = x.rulare;
    x.captura.pornesteInregistrarea(30_000, (blob) => {
      rulare.bucati.push(blob);
      const parte = rulare.parte++;
      x.upload = x.upload.then(async () => {
        for (let incercare = 0; incercare < 4; incercare++) {
          try {
            const semnat = await api.semneazaAudio(sid, rulare.r, parte, blob.size, rulare.start);
            await urca(semnat, blob, "audio/webm");
            return;
          } catch {
            await new Promise((ok) => setTimeout(ok, 2000 * (incercare + 1)));
          }
        }
        setAvertizari((a) => [...a, `O bucată din înregistrare (${hms(rulare.start + parte * 30_000)}) nu s-a încărcat.`]);
      });
    });
    // O ședință lungă (6 ore) se înregistrează în rulări de cel mult 2 ore: un fișier reunit rămâne
    // sub 50 MB (limita Storage) și sub 300 de minute (limita transcrierii finale Soniox).
    if (x.rotire) clearTimeout(x.rotire);
    x.rotire = setTimeout(() => {
      void (async () => {
        if (x.oprit || !x.captura) return;
        await x.captura.opresteInregistrarea();
        if (!x.oprit) rulareNoua.current();
      })();
    }, ROTIRE_MS);
  }, [sid]);

  useEffect(() => {
    rulareNoua.current = pornesteRulare;
  }, [pornesteRulare]);

  // firele invitaților merg doar cât linkul lor e deschis
  useEffect(() => {
    r.current.linkDeschis = !!link;
    r.current.fi?.seteazaActiv(!!link);
  }, [link]);

  const schimbaInvitatii = useCallback((st: Partial<StareInvitati>) => {
    if (st.link !== undefined) setLink(st.link);
    if (st.invitati) setInvitati(st.invitati);
  }, []);

  const pornesteMotorul = useCallback(
    async (captura: Captura) => {
      const x = r.current;
      x.captura = captura;
      setAreCaptura(true);
      // fluxuri rămase de la o pornire eșuată: se închid, cu secundele lor păstrate
      await x.flux?.opreste();
      await x.fi?.opreste();
      lasaFluxurile();
      x.t0 = performance.now();
      x.baza = Math.max(x.baza, ...x.segmente.map((s) => s.end), 0);
      x.ceasAudio = x.baza;
      x.oprit = false;
      const asamblor = new Asamblor(x.segmente.reduce((m, s) => Math.max(m, s.n), 0), {
        segment: (seg) => {
          adaugaSegment(seg);
          x.fi?.principalSegment(seg);
          x.fi?.principalDeschis(x.asamblor?.deschis() ?? null);
        },
        traducereActualizata: (seg) => {
          x.traduceriDeTrimis.set(seg.n, seg.trad ?? "");
          setSegmente([...x.segmente]);
          x.fi?.principalTraducere(seg);
        },
        sursa: (a, b) => x.niveluri.sursa(a, b),
        subiect: () => x.subiectCurent,
        tinta: () => x.tinta,
      });
      x.asamblor = asamblor;
      const cheie = await api.soniox(sid);
      x.cheie = cheie;
      const flux = new FluxTranscriere({
        cheie: async () => {
          const k = x.cheie ?? (await api.soniox(sid));
          x.cheie = null;
          return k;
        },
        timp: () => x.ceasAudio,
        codNou: () => {
          const c = urmatorulCod(x.coduri);
          x.coduri.add(c);
          return c;
        },
        onToken: (t) => {
          asamblor.token(t);
          const d = asamblor.deschis();
          setDeschis(d);
          x.fi?.principalDeschis(d);
        },
        onTraducere: (text, limbaSursa) => {
          asamblor.traducere(text, limbaSursa);
          const d = asamblor.deschis();
          setDeschis(d);
          x.fi?.principalDeschis(d);
        },
        onProvizoriu: (text, cod) => {
          setProvizoriu({ text, cod });
          x.fi?.principalProvizoriu(text);
        },
        onStare: (stare, mesaj) => setStareFlux({ stare, mesaj }),
      });
      x.flux = flux;
      // invitații: câte un flux pentru fiecare limbă cerută, în afară de cea a gazdei
      const fi = new FireInvitati({
        sid,
        timp: () => x.ceasAudio,
        hints: () => [x.limbaVorbita, ...LIMBI.filter((l) => l !== x.limbaVorbita)],
        cheie: (l) => api.soniox(sid, l),
        bilet: () => api.biletGazda(sid).then((b) => b.bilet),
        onInvitati: setInvitati,
        onFluxuri: setFluxuriInvitati,
      });
      fi.limbaPrincipala(x.tinta);
      fi.seteazaActiv(x.linkDeschis);
      if (x.inPauza) fi.pauza(true);
      x.fi = fi;
      captura.onPcm = (pcm) => {
        const ms = x.ceasAudio;
        x.ceasAudio += 100;
        flux.trimite(pcm, ms);
        x.fi?.pcm(pcm, ms);
      };
      captura.onNivel = (a, b) => {
        x.niveluri.adauga(x.ceasAudio, a, b);
        if (performance.now() - x.ultimNivel > 300) {
          x.ultimNivel = performance.now();
          setNiveluri({ mic: a, online: b });
        }
      };
      captura.onSursaOprita = (sursa) => {
        setSurseActive((s) => ({ ...s, [sursa]: false }));
        setAvertizari((a) => [...a, sursa === "online" ? "Partajarea sunetului ședinței s-a oprit." : "Microfonul s-a oprit."]);
      };
      const limbi = [limba, ...LIMBI.filter((l) => l !== limba)];
      await flux.porneste({ ...cheie.config, language_hints: limbi });
      // Pauză apăsat cât pornea motorul: fluxul rămâne în pauză, iar înregistrarea nu pornește
      if (x.inPauza) void flux.pauza(true);
      pornesteRulare();
    },
    [sid, limba, adaugaSegment, pornesteRulare, lasaFluxurile]
  );

  useEffect(() => {
    // garda e pusă înainte de orice așteptare: React (în dezvoltare) rulează efectul de două ori.
    // O ciornă nu pornește nimic singură: sunetul repornește doar la „Continuă ședința”.
    if (p.mod === "live" && p.captura && s0.stare === "live" && !r.current.pornit) {
      r.current.pornit = true;
      const pornire = pornesteMotorul(p.captura);
      urmareste(pornire);
      pornire.catch((e) => setStareFlux({ stare: "eroare", mesaj: e instanceof Error ? e.message : "Transcrierea nu a pornit" }));
    }
    // o singură dată, la montare
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // redarea unei înregistrări încărcate: frazele apar în ritmul ales
  useEffect(() => {
    if (p.mod !== "reda" || !p.segmenteRedare?.length || redareGata) return;
    const toate = p.segmenteRedare;
    const x = r.current;
    const interval = setInterval(() => {
      x.virtual += 250 * viteza;
      while (x.redareIndex < toate.length && toate[x.redareIndex].end <= x.virtual) {
        const s = toate[x.redareIndex++];
        const seg = { ...s, n: x.segmente.length + 1, subiect: x.subiectCurent };
        x.segmente.push(seg);
        x.coduri.add(seg.v);
      }
      setSegmente([...x.segmente]);
      setCeas(x.virtual);
      if (x.redareIndex >= toate.length) {
        setRedareGata(true);
        setStareFlux({ stare: "oprit", mesaj: "Redarea s-a terminat." });
        void sincronizeaza();
      }
    }, 250);
    return () => clearInterval(interval);
  }, [p.mod, p.segmenteRedare, viteza, redareGata, sincronizeaza]);

  // ceasul, închiderea frazelor după liniște și sincronizarea periodică
  useEffect(() => {
    const t1 = setInterval(() => {
      if (p.mod === "live") setCeas(timp());
      const a = r.current.asamblor;
      if (a) {
        a.verificaLiniste();
        const d = a.deschis();
        setDeschis(d);
        r.current.fi?.principalDeschis(d);
      }
    }, 1000);
    const t2 = setInterval(() => {
      const x = r.current;
      // în ciornă nu curge nimic: o cerere pe minut ajunge pentru răspunsurile asistentului (schimbările
      // făcute între timp pleacă oricum imediat, cu `eveniment`)
      if (x.ciorna && performance.now() - x.ultimaSincronizare < SINCRONIZARE_CIORNA_MS) return;
      void sincronizeaza();
    }, SINCRONIZARE_MS);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
  }, [p.mod, timp, sincronizeaza]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  // ── acțiunile din antet ─────────────────────────────────────────────────
  const redare = useRef<Redare | null>(null);
  const asculta = useCallback(
    (ms: number) => {
      if (!redare.current) {
        redare.current = new Redare(
          () => r.current.rulari,
          (nr) => (r.current.rulare.r === nr ? r.current.rulare.bucati : null),
          (nr) => api.audioUrls(sid, nr).then((x) => x.urls)
        );
      }
      redare.current.reda(ms).catch((e) => setToast(e instanceof Error ? e.message : "Nu se poate reda"));
    },
    [sid]
  );

  const marcheaza = useCallback(() => {
    const ms = Math.round(timp());
    const item: ItemMinuta = { id: idNou(), tip: "moment", text: "Moment marcat", ms, sursa: "utilizator" };
    setPentruMinuta((v) => [...v, item]);
    eveniment("moment", { ms, nota: "Moment marcat" });
    setToast(`Moment marcat la ${hms(ms)}`);
  }, [timp, eveniment]);

  const trecLaSubiect = useCallback(
    (id: string) => {
      const ms = Math.round(timp());
      r.current.subiectCurent = id;
      setAgenda((a) => a.map((t) => (t.id === id ? { ...t, stare: "curent" } : t.stare === "curent" ? { ...t, stare: "discutat" } : t)));
      setTreceri((t) => [...t, { subiect: id, ms }]);
      setSugestie(null);
      eveniment("subiect", { subiect: id, ms });
    },
    [timp, eveniment]
  );

  const adaugaSubiect = useCallback(
    (titlu: string, treci: boolean) => {
      if (!titlu.trim()) return;
      const nou: SubiectAgenda = { id: `n${idNou()}`, titlu: titlu.trim(), stare: "nou", motiv: "", adaugat_in_sedinta: true };
      const lista = [...agenda, nou];
      setAgenda(lista);
      eveniment("agenda", { agenda: lista.map((t) => ({ id: t.id, titlu: t.titlu })), ...(treci ? { treci_la: nou.id } : {}) });
      if (treci) {
        r.current.subiectCurent = nou.id;
        const ms = Math.round(timp());
        setAgenda(lista.map((t) => (t.id === nou.id ? { ...t, stare: "curent" } : t.stare === "curent" ? { ...t, stare: "discutat" } : t)));
        setTreceri((t) => [...t, { subiect: nou.id, ms }]);
      }
      setSubiectNou(null);
      setSugestie(null);
    },
    [agenda, eveniment, timp]
  );

  const schimbaLimba = useCallback(
    (l: Limba) => {
      if (l === limba) return;
      setLimba(l);
      eveniment("limba", { limba: l });
      const hints = [l, ...LIMBI.filter((x) => x !== l)];
      r.current.limbaVorbita = l;
      void r.current.flux?.schimba({ language_hints: hints });
      r.current.fi?.limbaVorbita(hints);
    },
    [limba, eveniment]
  );

  const schimbaTraducerea = useCallback(
    (t: string) => {
      setTraducere(t);
      r.current.tinta = t;
      eveniment("setari", { setari: { traducere: t } });
      void r.current.flux?.schimba({ translation: t ? { type: "one_way", target_language: t } : undefined });
      // invitații rămân pe limba lor: limba veche trece pe un flux separat, dacă o citește cineva
      r.current.fi?.limbaPrincipala(t);
    },
    [eveniment]
  );

  const comutaPauza = useCallback(async () => {
    const x = r.current;
    if (!x.captura || x.comutare) return;
    x.comutare = true;
    try {
      if (!x.inPauza) {
        x.inPauza = true;
        setPauza(true);
        if (x.rotire) clearTimeout(x.rotire);
        // de aici nu mai pleacă sunet și nu se mai înregistrează nimic; Soniox încheie întâi
        // vorbirea deja primită, ca fraza din clipa pauzei să se închidă întreagă, cu traducerea ei
        x.captura.pauza(true);
        const inregistrareOprita = x.captura.opresteInregistrarea();
        x.fi?.pauza(true);
        await x.flux?.pauza(true);
        x.asamblor?.inchide();
        await inregistrareOprita;
        eveniment("pauza");
      } else {
        x.inPauza = false;
        x.ceasAudio = timp();
        void x.flux?.pauza(false);
        x.fi?.pauza(false);
        x.captura.pauza(false);
        pornesteRulare();
        setPauza(false);
        eveniment("reluare");
      }
    } finally {
      x.comutare = false;
    }
  }, [eveniment, timp, pornesteRulare]);

  /** Pornește sunetul pe o captură nouă (după o reîncărcare sau dintr-o ciornă). `inainte` rulează după ce
   *  browserul a dat sunetul și înaintea fluxurilor (continuarea trece aici ședința înapoi pe live). */
  const pornesteDinNou = useCallback(
    async (inainte: () => Promise<void>, mesajEroare: string) => {
      const x = r.current;
      // un singur motor pe pagină: un al doilea clic, cât pornește primul, ar deschide încă un flux
      // spre Soniox, cu rândurile dublate, alt cod pentru același vorbitor și sunet care nu se oprește
      // la pauză
      if (x.pornit || x.comutare) return;
      x.pornit = true;
      setReiau(true);
      setEroareCiorna("");
      const captura = new Captura();
      const lucrare = (async () => {
        try {
          // întâi sunetul: browserul cere partajarea ecranului doar imediat după clic
          const rez = await captura.porneste(s0.setari.surse);
          setSurseActive(rez);
          setAvertizari(rez.avertizari);
          await inainte();
          await pornesteMotorul(captura);
        } catch (e) {
          await x.flux?.opreste();
          await x.fi?.opreste();
          await captura.opreste();
          lasaFluxurile();
          x.captura = null;
          x.pornit = false;
          setAreCaptura(false);
          setStareFlux({ stare: "eroare", mesaj: e instanceof Error ? e.message : mesajEroare });
        } finally {
          setReiau(false);
        }
      })();
      urmareste(lucrare);
      await lucrare;
    },
    [s0.setari.surse, pornesteMotorul, lasaFluxurile, urmareste]
  );

  const reiaDupaReincarcare = useCallback(() => pornesteDinNou(async () => {}, "Nu s-a putut relua"), [pornesteDinNou]);

  /** Ciorna: la o pauză lungă se oprește tot (sunetul, partajarea ecranului, fluxurile Soniox, ale
   *  invitaților și înregistrarea), iar ședința rămâne la „În ședință”, de unde se continuă. */
  const opresteMomentan = useCallback(async () => {
    const x = r.current;
    if (x.comutare || x.ciorna) return;
    if (
      !window.confirm(
        "Oprești ședința pentru moment?\n\nSunetul, partajarea ecranului și transcrierea se opresc, iar ce s-a spus până acum rămâne salvat. " +
          "Poți închide pagina: ședința rămâne în listă ca ciornă și o continui de acolo. Când s-a terminat de tot, apasă „Finalizează ședința”."
      )
    )
      return;
    x.comutare = true;
    setEroareCiorna("");
    try {
      if (x.pornire) {
        setOpresc("Aștept să pornească înregistrarea, ca s-o opresc…");
        await x.pornire;
      }
      // ceasul ședinței stă pe loc până la continuare: pauza lungă nu intră în durata ședinței
      x.baza = Math.round(timp());
      x.t0 = 0;
      setCeas(x.baza);
      x.oprit = true;
      if (x.rotire) clearTimeout(x.rotire);
      setOpresc("Opresc înregistrarea…");
      x.asamblor?.inchide();
      await x.flux?.opreste();
      await x.fi?.opreste();
      x.asamblor?.inchide();
      await x.captura?.opreste();
      lasaFluxurile();
      x.captura = null;
      x.asamblor = null;
      x.pornit = false;
      x.inPauza = false;
      x.ceasAudio = x.baza;
      setPauza(false);
      setAreCaptura(false);
      setDeschis(null);
      setProvizoriu({ text: "", cod: "" });
      setNiveluri({ mic: 0, online: 0 });
      setSurseActive({ microfon: false, online: false, avertizari: [] });
      setFluxuriInvitati([]);
      setStareFlux({ stare: "oprit" });
      setOpresc("Termin de încărcat înregistrarea…");
      await x.upload;
      setOpresc("Trimit ultimele fraze…");
      await trimiteTot();
      await api.ciorna(sid, x.baza);
      x.ciorna = true;
      setCiorna(true);
      p.onStare("ciorna");
    } catch (e) {
      // sunetul e oprit deja; ce n-a ajuns la server pleacă la următoarea încercare
      setEroareCiorna(e instanceof Error ? e.message : "Serverul nu răspunde");
    } finally {
      setOpresc("");
      x.comutare = false;
    }
  }, [sid, timp, lasaFluxurile, trimiteTot, p]);

  const continuaSedinta = useCallback(
    () =>
      pornesteDinNou(async () => {
        const x = r.current;
        await trimiteTot(); // schimbările din ciornă (traducerea, numele) ajung înaintea fluxului nou
        await api.continua(sid);
        x.ciorna = false;
        setCiorna(false);
        p.onStare("live");
      }, "Ședința nu a putut continua"),
    [pornesteDinNou, trimiteTot, sid, p]
  );

  const incheie = useCallback(async () => {
    if (
      !window.confirm(
        "Finalizezi ședința?\n\nÎnregistrarea se oprește definitiv, iar transcrierea finală pornește pe toată înregistrarea. " +
          "Ședința trece la „După ședință” și nu mai poate continua."
      )
    )
      return;
    const x = r.current;
    try {
      if (x.pornire) {
        setIncheiere("Aștept să pornească înregistrarea, ca s-o opresc…");
        await x.pornire;
      }
      x.oprit = true;
      if (x.rotire) clearTimeout(x.rotire);
      setIncheiere("Opresc înregistrarea…");
      x.asamblor?.inchide();
      await x.flux?.opreste();
      await x.fi?.opreste();
      x.asamblor?.inchide();
      await x.captura?.opreste();
      setIncheiere("Termin de încărcat înregistrarea…");
      await x.upload;
      setIncheiere("Trimit ultimele fraze…");
      await trimiteTot();
      setIncheiere("Pornesc transcrierea finală…");
      const { job_id } = await api.incheie(sid);
      p.onIncheiat(job_id);
    } catch (e) {
      setIncheiere("");
      setServer(e instanceof Error ? e.message : "Finalizarea a eșuat; reîncearcă.");
    }
  }, [sid, trimiteTot, p]);

  // scurtăturile: 1–9 subiectul, M momentul, L limba propusă
  const propunereLimba = useMemo(() => sugestieLimba(segmente, limba, ceas), [segmente, limba, ceas]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-9]$/.test(e.key)) {
        const tinta = agenda[parseInt(e.key, 10) - 1];
        if (tinta) trecLaSubiect(tinta.id);
      } else if (e.key === "m" || e.key === "M") {
        marcheaza();
      } else if ((e.key === "l" || e.key === "L") && propunereLimba) {
        schimbaLimba(propunereLimba as Limba);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [agenda, trecLaSubiect, marcheaza, propunereLimba, schimbaLimba]);

  // ── acțiunile din panou ─────────────────────────────────────────────────
  const peCard = (c: Card, actiune: "ignorat" | "notat" | "folosit") => {
    setCarduri((v) => v.map((x) => (x.id === c.id ? { ...x, stare: actiune } : x)));
    eveniment("card", { card: c.id, actiune });
    if (actiune === "notat") {
      const tip = (c.minuta_tip || "deschis") as TipMinuta;
      const item: ItemMinuta = { id: idNou(), tip, text: c.intrebare ? `${c.titlu}: ${c.text} (De întrebat: ${c.intrebare})` : `${c.titlu}: ${c.text}`, ms: c.creat_ms, sursa: "card" };
      setPentruMinuta((v) => [...v, item]);
      eveniment("minuta_adauga", { item });
    }
  };

  const peNume = (cod: string, n: string, cum: string) => {
    setVorbitoriServer((v) => {
      const exista = v.some((x) => x.cod === cod);
      const nou = exista ? v.map((x) => (x.cod === cod ? { ...x, nume: n, cum, sugestie: null } : x)) : v;
      return nou;
    });
    if (!vorbitoriServer.some((x) => x.cod === cod)) {
      setVorbitoriServer((v) => [...v, { cod, nume: n, cum, org: "", sugestie: null, unit_cu: null, unire_propusa: null, ver: 0, n: 0, prima_ms: 0, sursa: "" }]);
    }
    eveniment("nume", { cod, nume: n, cum });
  };

  const intreaba = async (text: string, cuManual: boolean) => {
    try {
      await sincronizeaza();
      await api.intrebare(sid, text, cuManual);
      setTimeout(() => void sincronizeaza(), 4000);
      setTimeout(() => void sincronizeaza(), 9000);
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Întrebarea nu a plecat");
    }
  };

  const duMa = (ms: number) => setFocus(ms + Math.random() / 1000);

  const curent = agenda.find((t) => t.stare === "curent");
  const neDiscutate = agenda.filter((t) => t.stare === "nou").length;

  return (
    <div className="flex flex-col gap-2 h-[calc(100vh-60px)] min-h-[640px]">
      {/* antetul */}
      <div className="bg-white border border-[#e2e5f0] rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              ciorna ? "bg-slate-400" : pauza ? "bg-amber-400" : stareFlux.stare === "live" || stareFlux.stare === "redare" ? "bg-red-500 animate-pulse" : "bg-slate-300"
            }`}
          />
          <span className="font-bold tabular-nums text-[#1e3a5f]">{hms(ceas)}</span>
          {p.mod === "reda" && <span className="text-[11px] text-slate-500">redare</span>}
          {pauza && !ciorna && <span className="text-[11px] font-semibold text-amber-700">în pauză · sunetul nu se mai trimite</span>}
          {ciorna && <span className="text-[11px] font-semibold text-slate-600">oprită pentru moment · ciornă</span>}
        </div>
        <div className="text-xs text-slate-600 min-w-0">
          <b>{s0.partener.nume}</b> · {s0.subiect || "fără subiect"}
          {s0.acord && <span className="text-slate-400"> · acord la {s0.acord.ora.slice(11, 16)}</span>}
        </div>
        {p.mod === "live" && (
          <div className="flex items-center gap-3 text-[11px] text-slate-500">
            <Nivel eticheta="🎙️ microfon" activ={surseActive.microfon} nivel={niveluri.mic} />
            <Nivel eticheta="💻 online" activ={surseActive.online} nivel={niveluri.online} />
          </div>
        )}
        <div className="text-[11px] text-slate-500">
          {s0.setari.model_live === "claude-fable-5-2" ? "Fable 5.2" : "Opus 5.5"} · cost {dolari(cost.total_usd)}
          {limita ? ` / ${dolari(limita)}` : ""}
          {cost.oprit && (
            <span className="ml-1 text-amber-700">
              · corelări oprite
              <button
                type="button"
                className="ml-1 underline"
                onClick={() => {
                  const nou = Math.round((limita || 10) * 1.5);
                  setLimita(nou);
                  eveniment("setari", { setari: { limita_usd: nou } });
                }}
              >
                ridică la {Math.round((limita || 10) * 1.5)} $
              </button>
            </span>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {p.mod === "reda" && !redareGata && (
            <Comutator<string> mic value={String(viteza)} optiuni={[["1", "×1"], ["4", "×4"], ["16", "×16"], ["60", "×60"]]} onChange={(v) => setViteza(Number(v))} />
          )}
          <Buton
            mic
            tip={asistentActiv ? "tertiar" : "secundar"}
            onClick={() => {
              const nou = !asistentActiv;
              setAsistentActiv(nou);
              eveniment("setari", { setari: { asistent_activ: nou } });
            }}
            titlu="Asistentul Claude: corelări, prezentări, sugestii. Oprit = doar transcriere și traducere, fără cost Claude în ședință."
          >
            {asistentActiv ? "🤖 Asistent pornit" : "🤖 Asistent oprit"}
          </Buton>
          <Buton mic tip="tertiar" onClick={marcheaza} titlu="Scurtătură: M">
            📍 Marchează momentul
          </Buton>
          {p.mod === "live" && (
            <span className="relative">
              <Buton
                mic
                tip={panouInvitati ? "secundar" : "tertiar"}
                onClick={() => setPanouInvitati((v) => !v)}
                titlu="Oameni fără cont care văd doar traducerea live, fiecare în limba lui, cu linkul ședinței"
              >
                👥 Invitați
                {link && ` · ${invitati.filter((i) => i.conectat).length}`}
              </Buton>
              {panouInvitati && (
                <PanouInvitati
                  sid={sid}
                  link={link}
                  invitati={invitati}
                  fluxuri={fluxuriInvitati}
                  onSchimbat={schimbaInvitatii}
                  onInchide={() => setPanouInvitati(false)}
                />
              )}
            </span>
          )}
          {p.mod === "live" && areCaptura && !ciorna && (
            <Buton mic tip="tertiar" onClick={() => void comutaPauza()} disabled={!!opresc || !!incheiere}>
              {pauza ? "▶ Reia" : "⏸ Pauză"}
            </Buton>
          )}
          {p.mod === "live" && !ciorna && (
            <Buton
              mic
              tip="tertiar"
              onClick={() => void opresteMomentan()}
              disabled={!!opresc || !!incheiere || reiau}
              titlu="Pentru o pauză lungă: se opresc sunetul, partajarea ecranului și transcrierea. Ședința rămâne ciornă și o continui mai târziu, chiar după ce închizi pagina."
            >
              ⏹ Oprește pentru moment
            </Buton>
          )}
          {ciorna && (
            <Buton mic tip="secundar" onClick={() => void continuaSedinta()} disabled={reiau || !!incheiere}>
              {reiau ? "Pornesc…" : "▶ Continuă ședința"}
            </Buton>
          )}
          <Buton
            mic
            tip="primar"
            onClick={() => void incheie()}
            disabled={!!incheiere || !!opresc || reiau}
            titlu="Ședința s-a terminat de tot: trece la „După ședință”, cu transcrierea finală și minuta."
          >
            ✅ Finalizează ședința
          </Buton>
        </div>
      </div>

      {(incheiere || opresc) && <Mesaj>{incheiere || opresc}</Mesaj>}
      {eroareCiorna && (
        <Mesaj ton="eroare">
          Oprirea pentru moment nu s-a salvat pe server ({eroareCiorna}). Sunetul e oprit; apasă din nou „Oprește pentru moment”.
        </Mesaj>
      )}
      {ciorna && !incheiere && (
        <Mesaj ton="atentie">
          <b>Ședința e oprită pentru moment (ciornă).</b> Sunetul, partajarea ecranului și transcrierea sunt oprite, iar ce s-a spus
          până acum e salvat. Poți închide pagina: ședința rămâne în listă și o continui de acolo. Când s-a terminat de tot, apasă
          „Finalizează ședința”.{" "}
          <button type="button" className="underline font-semibold disabled:no-underline disabled:opacity-70" disabled={reiau} onClick={() => void continuaSedinta()}>
            {reiau ? "Pornesc înregistrarea…" : "▶ Continuă ședința"}
          </button>
          {" · "}
          <button type="button" className="underline" disabled={reiau} onClick={p.onInapoi}>
            ← Lista ședințelor
          </button>
        </Mesaj>
      )}
      {p.mod === "live" && !areCaptura && !incheiere && !ciorna && !opresc && !eroareCiorna && (
        <Mesaj ton="atentie">
          Ședința e în curs, dar sunetul s-a oprit când s-a reîncărcat pagina. Transcrierea de până acum e salvată.{" "}
          <button type="button" className="underline font-semibold disabled:no-underline disabled:opacity-70" disabled={reiau} onClick={() => void reiaDupaReincarcare()}>
            {reiau ? "Pornesc înregistrarea…" : "▶ Reia înregistrarea"}
          </button>
        </Mesaj>
      )}
      {(stareFlux.stare === "eroare" || stareFlux.stare === "reconectare") && (
        <Mesaj ton={stareFlux.stare === "eroare" ? "eroare" : "atentie"}>
          {stareFlux.stare === "reconectare" ? "Transcrierea se reconectează; sunetul se păstrează între timp." : stareFlux.mesaj}
        </Mesaj>
      )}
      {stareFlux.stare === "oprit" && stareFlux.mesaj && <Mesaj ton="ok">{stareFlux.mesaj} Apasă „Finalizează ședința” pentru minută.</Mesaj>}
      {server && <Mesaj ton="atentie">Serverul nu răspunde ({server}). Transcrierea continuă; frazele se trimit când revine.</Mesaj>}
      {avertizari.map((a, i) => (
        <Mesaj key={i} ton="atentie">
          {a}
        </Mesaj>
      ))}

      {/* limba, traducerea, agenda */}
      <div className="bg-white border border-[#e2e5f0] rounded-xl px-3 py-2 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[11px] font-semibold text-slate-600">Limba transcrierii</span>
          <Comutator<Limba> mic value={limba} optiuni={LIMBI.map((l) => [l, NUME_LIMBA[l]])} onChange={schimbaLimba} />
          {limba !== s0.setari.limba_start && (
            <Buton mic tip="fantoma" onClick={() => schimbaLimba(s0.setari.limba_start)}>
              ↩ Înapoi la {NUME_LIMBA[s0.setari.limba_start]}
            </Buton>
          )}
          <span className="text-[11px] font-semibold text-slate-600 ml-2">Traducerea</span>
          <select className={`${INPUT} py-0.5`} value={traducere} onChange={(e) => schimbaTraducerea(e.target.value)} disabled={p.mod === "reda"}>
            {LIMBI.map((l) => (
              <option key={l} value={l}>
                {NUME_LIMBA[l]}
              </option>
            ))}
            <option value="">Fără traducere</option>
          </select>
        </div>
        {propunereLimba && (
          <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
            <span>Majoritatea frazelor din ultimele minute sunt în {NUME_LIMBA[propunereLimba]}. Treci pe {NUME_LIMBA[propunereLimba]}?</span>
            <Buton mic tip="primar" onClick={() => schimbaLimba(propunereLimba as Limba)}>
              Treci (L)
            </Buton>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600 mr-1">Subiectul discutat acum</span>
          {agenda.map((t, i) => (
            <button
              key={t.id}
              type="button"
              onClick={() => trecLaSubiect(t.id)}
              title={`Scurtătură: ${i + 1}`}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition-colors ${
                t.stare === "curent"
                  ? "bg-[#18257f] text-white border-[#18257f]"
                  : t.stare === "discutat"
                  ? "bg-[#eef0f8] text-[#18257f] border-[#d5daf0]"
                  : "bg-white text-slate-600 border-slate-200 hover:border-[#18257f]"
              }`}
            >
              {t.stare === "discutat" && "✓ "}
              {i < 9 && <span className="opacity-60 mr-1">{i + 1}</span>}
              {t.titlu}
              {t.adaugat_in_sedinta && " ＋"}
            </button>
          ))}
          {subiectNou === null ? (
            <Buton mic tip="tertiar" onClick={() => setSubiectNou("")}>
              + Subiect
            </Buton>
          ) : (
            <span className="flex items-center gap-1">
              <input autoFocus className={`${INPUT} py-0.5`} value={subiectNou} onChange={(e) => setSubiectNou(e.target.value)} placeholder="Subiect nou" />
              <Buton mic onClick={() => adaugaSubiect(subiectNou, false)}>
                Adaugă
              </Buton>
              <Buton mic tip="primar" onClick={() => adaugaSubiect(subiectNou, true)}>
                Adaugă și treci la el
              </Buton>
              <Buton mic tip="fantoma" onClick={() => setSubiectNou(null)}>
                ✕
              </Buton>
            </span>
          )}
          <Buton mic tip="fantoma" onClick={() => setEditeazaAgenda((v) => !v)}>
            ✎ Editează agenda
          </Buton>
          <span className="text-[10.5px] text-slate-400 ml-auto">
            {curent ? `acum: ${curent.titlu}` : "niciun subiect ales"} · {neDiscutate} nediscutate
          </span>
        </div>
        {editeazaAgenda && (
          <div className="flex flex-col gap-1 border-t border-slate-100 pt-2">
            {agenda.map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <input
                  className={`${INPUT} py-0.5 flex-1`}
                  defaultValue={t.titlu}
                  onBlur={(e) => {
                    if (e.target.value.trim() && e.target.value !== t.titlu) {
                      const lista = agenda.map((x) => (x.id === t.id ? { ...x, titlu: e.target.value.trim() } : x));
                      setAgenda(lista);
                      eveniment("agenda", { agenda: lista.map((x) => ({ id: x.id, titlu: x.titlu })) });
                    }
                  }}
                />
                {t.stare === "nou" ? (
                  <button
                    type="button"
                    className="text-slate-400 hover:text-red-600 text-xs"
                    onClick={() => {
                      const lista = agenda.filter((x) => x.id !== t.id);
                      setAgenda(lista);
                      eveniment("agenda", { agenda: lista.map((x) => ({ id: x.id, titlu: x.titlu })) });
                    }}
                  >
                    ✕ scoate
                  </button>
                ) : (
                  <span className="text-[10.5px] text-slate-400">discutat, rămâne</span>
                )}
              </div>
            ))}
          </div>
        )}
        {sugestie && (
          <div className="flex flex-wrap items-center gap-2 text-xs bg-[#eef0f8] border border-[#d5daf0] rounded-lg px-2 py-1">
            <span>
              💡 {sugestie.tip === "schimbare" ? `Se discută despre „${agenda.find((t) => t.id === sugestie.subiect_id)?.titlu ?? sugestie.titlu}”` : `Se discută ceva ce nu e în agendă: „${sugestie.titlu}”`}
              {sugestie.motiv ? ` — ${sugestie.motiv}` : ""}
            </span>
            {sugestie.tip === "schimbare" ? (
              <Buton mic tip="primar" onClick={() => trecLaSubiect(sugestie.subiect_id)}>
                Treci la el
              </Buton>
            ) : (
              <>
                <Buton mic tip="primar" onClick={() => adaugaSubiect(sugestie.titlu, true)}>
                  Adaugă și treci la el
                </Buton>
                <Buton mic onClick={() => adaugaSubiect(sugestie.titlu, false)}>
                  Doar adaugă
                </Buton>
              </>
            )}
            <Buton
              mic
              tip="fantoma"
              onClick={() => {
                r.current.sugestieRespinsa = sugestie.id;
                setSugestie(null);
                eveniment("sugestie_subiect");
              }}
            >
              Nu
            </Buton>
          </div>
        )}
      </div>

      {/* transcrierea și asistentul */}
      <div className="grid gap-2 flex-1 min-h-0 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Transcriere
          segmente={segmente}
          deschis={deschis}
          provizoriu={provizoriu}
          nume={nume}
          limbaCurenta={limba}
          traducere={traducere}
          treceri={treceri}
          agenda={agenda}
          focus={focus}
          onAsculta={asculta}
          onVorbitor={(cod) => {
            setFila("vorbitori");
            setEvidentiat(cod);
            setTimeout(() => document.getElementById(`vorbitor-${cod}`)?.scrollIntoView({ block: "center" }), 50);
          }}
        />
        <PanouAsistent
          fila={fila}
          setFila={setFila}
          carduri={carduri}
          discutie={discutie}
          vorbitori={vorbitori}
          pentruMinuta={pentruMinuta}
          participanti={s0.setari.participanti}
          numeUtilizator={p.numeUtilizator}
          intrebariRapide={p.intrebariRapide}
          manualeActive={s0.setari.manuale}
          asistentActiv={asistentActiv}
          scanare={scanare}
          evidentiat={evidentiat}
          onDuMa={duMa}
          onCard={peCard}
          onIntreaba={(t, m) => void intreaba(t, m)}
          onNume={peNume}
          onRespingeSugestia={(cod) => {
            setVorbitoriServer((v) => v.map((x) => (x.cod === cod ? { ...x, sugestie: null } : x)));
            eveniment("sugestie_respinsa", { cod });
          }}
          onUneste={(cod, cu) => {
            setVorbitoriServer((v) => v.map((x) => (x.cod === cod ? { ...x, unit_cu: cu } : x)));
            eveniment(cu ? "uneste" : "separa", cu ? { cod, in: cu } : { cod });
          }}
          onAsculta={asculta}
          onMinutaAdauga={(tip, text) => {
            const item: ItemMinuta = { id: idNou(), tip, text, ms: Math.round(timp()), sursa: "utilizator" };
            setPentruMinuta((v) => [...v, item]);
            eveniment("minuta_adauga", { item });
          }}
          onMinutaModifica={(id, text, tip) => {
            setPentruMinuta((v) => v.map((x) => (x.id === id ? { ...x, text, tip } : x)));
            eveniment("minuta_modifica", { item_id: id, text, tip_item: tip });
          }}
          onMinutaSterge={(id) => {
            setPentruMinuta((v) => v.filter((x) => x.id !== id));
            eveniment("minuta_sterge", { item_id: id });
          }}
        />
      </div>
      {toast && (
        <div className="fixed bottom-4 right-4 bg-[#18257f] text-white text-xs rounded-lg px-3 py-2 shadow-lg z-50">{toast}</div>
      )}
    </div>
  );
}

function Nivel({ eticheta, activ, nivel }: { eticheta: string; activ: boolean; nivel: number }) {
  const latime = Math.min(100, Math.round(Math.sqrt(nivel) * 220));
  return (
    <span className={`flex items-center gap-1 ${activ ? "" : "opacity-40 line-through"}`}>
      {eticheta}
      <span className="w-12 h-1.5 bg-slate-100 rounded-full overflow-hidden inline-block">
        <span className="block h-full bg-green-500 transition-all" style={{ width: `${activ ? latime : 0}%` }} />
      </span>
    </span>
  );
}
