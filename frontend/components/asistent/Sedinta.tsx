"use client";
// În ședință: sunetul merge la Soniox (transcriere + traducere live), înregistrarea urcă pe
// bucăți în Storage, iar la ~10 s pagina trimite frazele noi și schimbările ei la server și
// primește în același răspuns cardurile și răspunsurile asistentului. Același ecran redă și o
// înregistrare încărcată („ca în ședință”), cu frazele transcrise deja.
// Invitații (PanouInvitati) intră fără cont, cu linkul ședinței, și văd doar traducerea, fiecare în
// limba lui: firele lor le ține FireInvitati, cu câte un flux Soniox pentru fiecare limbă cerută în
// afară de a gazdei.
// După o continuare (Continuă, o reîncărcare, schimbarea limbii), un vorbitor vechi primește cod nou:
// recunoașterea (lib/asistent/recunoastere.ts) îl leagă după voce de codul vechi, iar rândurile lui
// arată ca ale aceluia; „Separă” din lista vorbitorilor desface unirea.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, urca } from "@/lib/asistent/api";
import { Captura, Redare, type RezultatCaptare } from "@/lib/asistent/audio";
import { bucatiRamase, pastreazaBucata, uitaBucata } from "@/lib/asistent/bucatiIdb";
import { idFila } from "@/lib/asistent/fila";
import { FireInvitati, type FluxInvitati } from "@/lib/asistent/invitati";
import { MotorSedinta, type Dorit, type StareMotor } from "@/lib/asistent/motor";
import { Recunoastere } from "@/lib/asistent/recunoastere";
import { Asamblor, Niveluri, sugestieLimba } from "@/lib/asistent/segmente";
import { FluxTranscriere, type StareFlux } from "@/lib/asistent/soniox";
import { BancaVoci } from "@/lib/asistent/voci";
import { depozitVoci } from "@/lib/asistent/vociIdb";
import {
  LIMBI,
  NUME_LIMBA,
  hms,
  idNou,
  oraLocala,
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
/** Cât așteaptă „Preia înregistrarea aici” ca fila care înregistrează să predea locul: aceea află la
 *  următoarea ei sincronizare; una dispărută îl pierde oricum după 25 s. */
const PRELUARE_MS = 45_000;
const SINCRONIZARE_CIORNA_MS = 60_000;
/** În pauză, fluxurile Soniox (ale gazdei și ale invitaților) rămân deschise și se plătesc: după atâta
 *  pauză, pagina propune „Oprește pentru moment”… */
const PAUZA_LUNGA_MS = 5 * 60_000;
/** …iar după atâta, oprirea pentru moment se face singură. */
const PAUZA_OPRIRE_MS = 30 * 60_000;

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
  // ce face motorul acum și ce i s-a cerut (vezi lib/asistent/motor.ts); prima pornire e cerută din start
  const [motorAcum, setMotorAcum] = useState<{ stare: StareMotor; dorit: Dorit }>(() => ({
    stare: "oprit",
    dorit: p.mod === "live" && p.captura && s0.stare === "live" ? "live" : "oprit",
  }));
  const pauza = motorAcum.dorit === "pauza";
  /** Sunetul e pornit, pornește sau se oprește. */
  const motorActiv = motorAcum.dorit !== "oprit" || motorAcum.stare !== "oprit";
  const reiau = motorAcum.stare === "pornire";
  const [fila, setFila] = useState<Fila>("corelari");
  const [focus, setFocus] = useState<number | null>(null);
  const [evidentiat, setEvidentiat] = useState<string | null>(null);
  const [server, setServer] = useState("");
  /** Înregistrarea nu poate urca acum (fără rețea): bucățile așteaptă pe disc. */
  const [incarcareBlocata, setIncarcareBlocata] = useState(false);
  /** Bucăți rămase pe disc de la o pagină de dinainte, încă de urcat. */
  const [ramase, setRamase] = useState(0);
  const [niveluri, setNiveluri] = useState({ mic: 0, online: 0 });
  const [surseActive, setSurseActive] = useState(p.rezultatCaptura ?? { microfon: false, online: false, avertizari: [] });
  const [incheiere, setIncheiere] = useState("");
  const [viteza, setViteza] = useState(4);
  const [redareGata, setRedareGata] = useState(false);
  const [editeazaAgenda, setEditeazaAgenda] = useState(false);
  const [subiectNou, setSubiectNou] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  /** Ciorna: ședința oprită pentru moment (o pauză lungă), de unde se continuă sau se finalizează. */
  const [ciorna, setCiorna] = useState(s0.stare === "ciorna");
  const [opresc, setOpresc] = useState("");
  const [eroareCiorna, setEroareCiorna] = useState("");
  /** Pauza ține de mai mult de PAUZA_LUNGA_MS. */
  const [pauzaLunga, setPauzaLunga] = useState(false);
  /** Ciorna a venit din oprirea singură, după PAUZA_OPRIRE_MS de pauză. */
  const [opritAutomat, setOpritAutomat] = useState(false);
  /** Altă filă (sau alt laptop) înregistrează ședința: fila asta doar citește. */
  const [altaFila, setAltaFila] = useState(!!s0.motor_altul);
  const [link, setLink] = useState<LinkInvitati | null>(s0.link ?? null);
  const [invitati, setInvitati] = useState<Invitat[]>([]);
  const [fluxuriInvitati, setFluxuriInvitati] = useState<FluxInvitati[]>([]);
  const [panouInvitati, setPanouInvitati] = useState(false);

  const r = useRef({
    ack: s0.segmente.reduce((m, x) => Math.max(m, x.n), 0),
    ver: s0.ver,
    evenimente: [] as Eveniment[],
    inZbor: false,
    niveluri: new Niveluri(),
    segmente: [...s0.segmente] as Segment[],
    coduri: new Set<string>([...s0.vorbitori_lista.map((v) => v.cod), ...s0.segmente.map((x) => x.v)]),
    subiectCurent: s0.agenda.find((t) => t.stare === "curent")?.id ?? "",
    redareIndex: 0,
    virtual: 0,
    sugestieRespinsa: "",
    ultimNivel: 0,
    /** Traducerile sosite după ce fraza a plecat la server: se trimit ca evenimente „traducere”. */
    traduceriDeTrimis: new Map<number, string>(),
    /** Ciorna, pentru sincronizarea periodică (care rulează în afara randării). */
    ciorna: s0.stare === "ciorna",
    ultimaSincronizare: 0,
    /** „Oprește pentru moment” sau „Finalizează” e în curs: un al doilea clic nu mai pornește nimic. */
    inchidere: false,
    /** Altă filă înregistrează (pentru ieșirea din ecran, care rulează în afara randării). */
    altaFila: !!s0.motor_altul,
    /** Crește de câte ori fila ia locul de înregistrator: un răspuns cerut înainte e vechi. */
    loc: 0,
    /** Cod → codul cu care s-a unit (din lista vorbitorilor), pentru recunoașterea după voce. */
    unite: new Map(s0.vorbitori_lista.flatMap((v) => (v.unit_cu ? [[v.cod, v.unit_cu] as const] : []))),
    /** Codurile unite sau separate de mână: recunoașterea nu le mai atinge. */
    deMana: new Set<string>(),
  });
  /** Fila tocmai a luat locul de înregistrator (cheia Soniox, continuarea, predarea): nu mai doar
   *  citește. Altfel, un răspuns de dinainte (de exemplu, cât fila care a oprit ședința își mai ține
   *  locul) ar lăsa-o „doar citește”, iar la închidere n-ar mai trimite ciorna. */
  const amLocul = useCallback(() => {
    const x = r.current;
    x.loc++;
    x.altaFila = false;
    setAltaFila(false);
  }, []);
  // evenimentele motorului (pauza, reluarea) pleacă prin funcția paginii, ținută aici la zi
  const laEveniment = useRef<(tip: string) => void>(() => {});
  // părintele află de ciornă și în afara clicurilor (sincronizarea, ieșirea din ecran)
  const laStare = useRef(p.onStare);
  // oprirea singură după o pauză prea lungă, apelată din ceasul paginii (ținută la zi mai jos)
  const laPauzaPreaLunga = useRef<() => Promise<void>>(async () => {});
  // oprirea sunetului când altă filă a preluat înregistrarea, apelată din sincronizare
  const laPreluare = useRef<(ciornaPeServer: boolean) => Promise<void>>(async () => {});
  // oprirea pentru moment când altă filă cere înregistrarea, apelată din sincronizare
  const laPredare = useRef<() => Promise<void>>(async () => {});
  // Recunoașterea vorbitorilor după voce și banca ei de voci: trăiesc cât pagina, peste fluxurile
  // pornite de motor; banca se păstrează în browser (IndexedDB) peste o reîncărcare.
  const recRef = useRef<Recunoastere | null>(null);
  // unirea găsită de recunoaștere, ținută la zi mai jos (pleacă la server ca eveniment)
  const laRecunoscut = useRef<(cod: string, tinta: string) => void>(() => {});
  const recunoastere = useCallback((): Recunoastere => {
    recRef.current ??= new Recunoastere({
      banca: new BancaVoci({ sid, depozit: depozitVoci }),
      codEfectiv: (cod) => r.current.unite.get(cod) ?? cod,
      onRecunoscut: (cod, tinta) => laRecunoscut.current(cod, tinta),
    });
    return recRef.current;
  }, [sid]);
  // Motorul: captura, fluxurile Soniox (gazda și invitații), asamblorul, înregistrarea și ceasul.
  // Pagina îi spune ce vrea („live”, „pauză”, „oprit”), iar el ajunge acolo pas cu pas. Se face o
  // singură dată, la prima folosire (dintr-un efect sau dintr-un clic, nu la randare), din ședința
  // de la montare: părintele schimbă obiectul ședinței la fiecare trecere între live și ciornă.
  const inceput = useRef(s0);
  const motorRef = useRef<MotorSedinta | null>(null);
  const motor = useCallback((): MotorSedinta => {
    if (motorRef.current) return motorRef.current;
    const ses = inceput.current;
    motorRef.current = new MotorSedinta(
      {
        sid,
        surse: ses.setari.surse,
        limbi: LIMBI,
        fabrici: {
          captura: () => new Captura(),
          flux: (o) => new FluxTranscriere(o),
          fire: (o) => new FireInvitati(o),
          asamblor: (n, cb) => new Asamblor(n, cb),
        },
        cheie: (l) =>
          api.soniox(sid, l).then((k) => {
            amLocul();
            return k;
          }),
        bilet: () => api.biletGazda(sid).then((b) => b.bilet),
        incarcaBucata: async (nr, parte, bucata, start, fila) => {
          const semnat = await api.semneazaAudio(sid, nr, parte, bucata.size, start, fila);
          await urca(semnat, bucata, "audio/webm");
        },
        // pe disc până urcă, cu fila care le-a înregistrat (rularea e a ei pe server)
        bucati: {
          pastreaza: (b) => pastreazaBucata(sid, { ...b, fila: idFila() }),
          uita: (nr, parte) => uitaBucata(sid, nr, parte),
        },
        capatSegmente: () => r.current.segmente.reduce((m, s) => Math.max(m, s.end), 0),
        ultimulN: () => r.current.segmente.reduce((m, s) => Math.max(m, s.n), 0),
        codNou: () => {
          const c = urmatorulCod(r.current.coduri);
          r.current.coduri.add(c);
          return c;
        },
        recunoastere: recunoastere(),
        subiect: () => r.current.subiectCurent,
        sursa: (a, b) => r.current.niveluri.sursa(a, b),
        la: {
          stare: (stare, dorit) => setMotorAcum({ stare, dorit }),
          surse: (rez) => {
            setSurseActive(rez);
            setAvertizari(rez.avertizari);
          },
          segment: (seg, deschisAcum) => {
            const x = r.current;
            x.segmente.push(seg);
            x.coduri.add(seg.v);
            setSegmente([...x.segmente]);
            setDeschis(deschisAcum);
          },
          traducere: (seg) => {
            r.current.traduceriDeTrimis.set(seg.n, seg.trad ?? "");
            setSegmente([...r.current.segmente]);
          },
          deschis: setDeschis,
          provizoriu: (text, cod) => setProvizoriu({ text, cod }),
          stareFlux: (stare, mesaj) => setStareFlux({ stare, mesaj }),
          nivel: (ms, a, b) => {
            const x = r.current;
            x.niveluri.adauga(ms, a, b);
            if (performance.now() - x.ultimNivel > 300) {
              x.ultimNivel = performance.now();
              setNiveluri({ mic: a, online: b });
            }
          },
          sursaOprita: (sursa) => {
            setSurseActive((s) => ({ ...s, [sursa]: false }));
            setAvertizari((a) => [...a, sursa === "online" ? "Partajarea sunetului ședinței s-a oprit." : "Microfonul s-a oprit."]);
          },
          invitati: setInvitati,
          fluxuriInvitati: setFluxuriInvitati,
          eveniment: (tip) => laEveniment.current(tip),
          bucataPierduta: (ms) => setAvertizari((a) => [...a, `O bucată din înregistrare (${hms(ms)}) nu s-a încărcat.`]),
          incarcare: setIncarcareBlocata,
          ramase: setRamase,
          eroare: (mesaj) => setStareFlux({ stare: "eroare", mesaj }),
        },
      },
      {
        baza: ses.durata_ms,
        rulari: ses.audio.rulari,
        // secundele Soniox de dinainte de o reîncărcare sau de o ciornă: serverul păstrează maximul
        // primit, deci fluxurile noi numără în continuarea lor
        soniox: {
          live: ses.cost?.soniox_live_s ?? 0,
          traducere: ses.cost?.soniox_traducere_s ?? 0,
          invitati: ses.cost?.soniox_invitati_s ?? 0,
        },
        limba: ses.setari.limba_start,
        tinta: ses.sursa === "vtt" ? "" : (ses.setari.traducere as string),
        link: !!ses.link,
      }
    );
    return motorRef.current;
  }, [sid, amLocul, recunoastere]);
  const [asistentActiv, setAsistentActiv] = useState(s0.setari.asistent_activ !== false);

  // Bucățile rămase pe disc de la o pagină de dinainte a ședinței (închisă cât încă urcau, reîncărcată
  // fără internet, un calculator oprit brusc) urcă de aici, fără niciun clic. Discul se recitește la
  // pornirea înregistrării (aduceLaZi), ca rularea nouă să vină după rulările lor, și la finalizare, care
  // altfel le-ar șterge neurcate: o filă închisă între timp își lasă acolo bucățile.
  const urcaRamase = useCallback(async () => {
    const lista = await bucatiRamase(sid).catch(() => []);
    if (lista.length) void motor().urcaRamase(lista);
  }, [sid, motor]);
  const ramaseCerute = useRef(false);
  useEffect(() => {
    if (p.mod !== "live" || ramaseCerute.current) return;
    ramaseCerute.current = true;
    void urcaRamase();
  }, [p.mod, urcaRamase]);

  const timp = useCallback(() => (p.mod === "reda" ? r.current.virtual : motor().timp()), [p.mod, motor]);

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

  const radacina = useMemo(() => {
    const m: Record<string, string> = {};
    for (const v of vorbitori) if (v.unit_cu) m[v.cod] = v.unit_cu;
    return m;
  }, [vorbitori]);

  // unirile din lista de pe server (și din clicurile de mai jos) ajung la recunoaștere
  useEffect(() => {
    r.current.unite = new Map(vorbitoriServer.flatMap((v) => (v.unit_cu ? [[v.cod, v.unit_cu] as const] : [])));
  }, [vorbitoriServer]);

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
    // fila trimite sunet acum (nu doar pornește: cât browserul întreabă de microfon și de ecran, locul
    // e încă al celeilalte file, iar răspunsul nu trebuie să oprească pornirea)
    const inregistreaza = () => motor().stare === "live" || motor().stare === "pauza";
    const inregistram = inregistreaza();
    const ciornaLaTrimitere = x.ciorna;
    const locLaTrimitere = x.loc;
    try {
      const raspuns = await api.live(sid, {
        segmente: deTrimis,
        evenimente: ev,
        ver: x.ver,
        timp_ms: Math.round(timp()),
        soniox_s: motor().secundeSoniox(),
        inregistrez: inregistram,
      });
      x.ack = raspuns.ack;
      x.ver = raspuns.ver;
      setServer("");
      // altă filă (sau alt laptop) înregistrează: asta doar citește. Un răspuns cerut înainte ca fila
      // să ia locul (vezi amLocul) e vechi
      const alta = !!raspuns.motor_altul && x.loc === locLaTrimitere;
      x.altaFila = alta;
      setAltaFila(alta);
      if (alta && inregistram && inregistreaza() && !x.inchidere) {
        // i s-a preluat locul: se oprește, iar dacă fila nouă a și oprit ședința, trece în ciornă
        void laPreluare.current(raspuns.stare === "ciorna");
      } else if (raspuns.predare && inregistram && inregistreaza() && !x.inchidere) {
        // altă filă cere înregistrarea: sunetul se oprește aici, cu tot ce s-a înregistrat, iar fila
        // aceea continuă ședința
        void laPredare.current();
      } else if (raspuns.stare === "live" && x.ciorna && ciornaLaTrimitere && !x.inchidere) {
        // altă filă a continuat ședința oprită pentru moment: aici se citește (sau se reia, dacă nu
        // mai înregistrează nimeni). Un răspuns cerut înainte ca fila să treacă în ciornă e vechi
        x.ciorna = false;
        setCiorna(false);
        setOpritAutomat(false);
        laStare.current("live");
      } else if (raspuns.stare === "ciorna" && !x.ciorna && !x.inchidere) {
        // ședința oprită pentru moment din altă parte: din fila care o înregistra sau de cererea
        // trimisă de pagina ei de dinainte de reîncărcare (care poate sosi după)
        const m = motor();
        if (m.dorit === "oprit" && m.stare === "oprit") {
          x.ciorna = true;
          setCiorna(true);
          laStare.current("ciorna");
        } else {
          // aceeași filă, reîncărcată, iar sunetul merge aici: ședința rămâne în curs
          void api.continua(sid).then(amLocul, () => {});
        }
      }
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
  }, [sid, timp, motor, amLocul]);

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

  /** Înainte de oprire sau de finalizare: ce n-a ajuns la server (frazele, schimbările, traducerile
   *  întârziate; cel mult 4 încercări) și, cel puțin o dată, ceasul și secundele Soniox, care cresc și
   *  fără fraze noi (de exemplu, într-o pauză). */
  const trimiteTot = useCallback(async () => {
    const x = r.current;
    for (let i = 0; i < 4 && (i === 0 || x.segmente.some((s) => s.n > x.ack) || x.evenimente.length || x.traduceriDeTrimis.size); i++) {
      while (x.inZbor) await new Promise((ok) => setTimeout(ok, 200));
      await sincronizeaza();
    }
  }, [sincronizeaza]);

  // pauza și reluarea, anunțate de motor, pleacă la server ca evenimente
  useEffect(() => {
    laEveniment.current = (tip) => eveniment(tip);
  }, [eveniment]);

  // un vorbitor vechi, recunoscut după voce sub un cod nou: rândurile codului nou trec la cel vechi
  useEffect(() => {
    laRecunoscut.current = (cod, tinta) => {
      const x = r.current;
      if (cod === tinta || x.deMana.has(cod) || x.unite.has(cod)) return;
      x.unite.set(cod, tinta);
      setVorbitoriServer((v) =>
        v.some((y) => y.cod === cod)
          ? v.map((y) => (y.cod === cod ? { ...y, unit_cu: tinta, unit_auto: true } : y))
          : [...v, { cod, nume: "", cum: "", org: "", sugestie: null, unit_cu: tinta, unit_auto: true, unire_propusa: null, ver: 0, n: 0, prima_ms: 0, sursa: "" }]
      );
      eveniment("uneste", { cod, in: tinta, auto: true });
    };
  }, [eveniment]);

  useEffect(() => {
    laStare.current = p.onStare;
  }, [p.onStare]);

  // firele invitaților merg doar cât linkul lor e deschis
  useEffect(() => {
    motor().seteazaLink(!!link);
  }, [motor, link]);

  const schimbaInvitatii = useCallback((st: Partial<StareInvitati>) => {
    if (st.link !== undefined) setLink(st.link);
    if (st.invitati) setInvitati(st.invitati);
  }, []);

  useEffect(() => {
    // o singură dată, la montare (motorul nu pornește de două ori, chiar dacă React rulează efectul
    // de două ori în dezvoltare). O ciornă nu pornește nimic singură: sunetul repornește la „Continuă”.
    if (p.mod === "live" && p.captura && s0.stare === "live") void motor().porneste({ captura: p.captura });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── ieșirea din ecran în timpul ședinței ────────────────────────────────
  /** Gazda a trecut la alt modul din meniu fără „Oprește pentru moment”: oprirea pentru moment se face
   *  de aici, ca sunetul, partajarea ecranului și fluxurile Soniox să nu rămână pornite pe ascuns, iar
   *  frazele să ajungă pe server. Ședința apare în listă ca ciornă și se continuă de acolo. */
  const plecare = useCallback(async () => {
    const x = r.current;
    if (p.mod !== "live" || x.ciorna || x.inchidere) return;
    x.inchidere = true;
    try {
      const m = motor();
      await m.opreste();
      // altă filă înregistrează: ședința merge mai departe acolo
      if (x.altaFila) return;
      await m.asteaptaIncarcarea();
      await trimiteTot();
      await api.ciorna(sid, Math.round(m.timp()));
      x.ciorna = true;
      laStare.current("ciorna");
    } catch {
      // sunetul e oprit oricum; ședința rămâne în curs pe server și se reia când e redeschisă
    } finally {
      x.inchidere = false;
    }
  }, [p.mod, motor, trimiteTot, sid]);
  const laPlecare = useRef(plecare);
  useEffect(() => {
    laPlecare.current = plecare;
  }, [plecare]);
  const montat = useRef(false);
  useEffect(() => {
    montat.current = true;
    return () => {
      montat.current = false;
      // în dezvoltare, React demontează și remontează o dată, pe loc: oprirea se amână o clipă, iar o
      // remontare o anulează
      setTimeout(() => {
        if (!montat.current) void laPlecare.current();
      }, 0);
    };
  }, []);

  // Fila închisă sau reîncărcată (după confirmarea browserului): nu se mai poate aștepta nimic. Fraza
  // deschisă se încheie pe loc, iar ultimul lot pleacă odată cu ciorna, într-o singură cerere care
  // ajunge și după ce pagina s-a închis. Ședința se continuă apoi din ciornă.
  useEffect(() => {
    if (p.mod !== "live") return;
    const laInchidere = () => {
      const x = r.current;
      if (x.ciorna) return;
      const m = motor();
      m.inchideFraza();
      void m.opreste();
      // altă filă înregistrează: ședința merge mai departe acolo
      if (x.altaFila) return;
      const evenimente = [...x.evenimente];
      for (const [n, trad] of x.traduceriDeTrimis) if (n <= x.ack) evenimente.push({ id: idNou(), tip: "traducere", n, trad });
      api.ciornaLaPlecare(sid, {
        timp_ms: Math.round(m.timp()),
        segmente: x.segmente.filter((s) => s.n > x.ack),
        evenimente,
        soniox_s: m.secundeSoniox(),
      });
      // o pagină întoarsă din istoricul browserului arată ciorna, ca serverul
      x.ciorna = true;
      setCiorna(true);
      laStare.current("ciorna");
    };
    window.addEventListener("pagehide", laInchidere);
    return () => window.removeEventListener("pagehide", laInchidere);
  }, [p.mod, sid, motor]);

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

  // ceasul, pauza lungă, închiderea frazelor după liniște și sincronizarea periodică
  useEffect(() => {
    const t1 = setInterval(() => {
      if (p.mod === "live") {
        setCeas(timp());
        const pauzaDe = motor().durataPauzei();
        setPauzaLunga(pauzaDe >= PAUZA_LUNGA_MS);
        if (pauzaDe >= PAUZA_OPRIRE_MS) void laPauzaPreaLunga.current();
      }
      motor().verificaLiniste();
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
  }, [p.mod, timp, sincronizeaza, motor]);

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
          () => motor().rulari,
          (nr) => motor().bucatiLocale(nr),
          (nr) => api.audioUrls(sid, nr).then((x) => x.urls)
        );
      }
      redare.current.reda(ms).catch((e) => setToast(e instanceof Error ? e.message : "Nu se poate reda"));
    },
    [sid, motor]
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
      motor().schimbaLimba(l);
    },
    [limba, eveniment, motor]
  );

  const schimbaTraducerea = useCallback(
    (t: string) => {
      setTraducere(t);
      eveniment("setari", { setari: { traducere: t } });
      motor().schimbaTraducerea(t);
    },
    [eveniment, motor]
  );

  // Pauză și Reia doar spun motorului ce se vrea: un clic dat cât încă se închide fraza sau cât
  // încă pornește motorul se aplică după pasul în curs, fără sunet trimis în pauză
  const comutaPauza = useCallback(() => {
    const m = motor();
    m.pauza(m.dorit !== "pauza");
    setPauzaLunga(false);
  }, [motor]);

  /** Înainte ca fila să pornească sunetul: frazele și rulările înregistrate între timp în altă filă (o
   *  filă care doar citește nu le primește), ca frazele și rularea ei nouă să vină după ele. Altfel
   *  frazele noi ar primi numere pe care serverul le are deja și s-ar pierde. */
  const aduceLaZi = useCallback(async () => {
    await urcaRamase();
    const ses = await api.sesiune(sid);
    const x = r.current;
    const stiute = new Set(x.segmente.map((s) => s.n));
    const noi = ses.segmente.filter((s) => !stiute.has(s.n));
    if (noi.length) {
      for (const s of noi) {
        x.segmente.push(s);
        x.coduri.add(s.v);
      }
      x.segmente.sort((a, b) => a.n - b.n);
      setSegmente([...x.segmente]);
    }
    x.ack = ses.segmente.reduce((m, s) => Math.max(m, s.n), x.ack);
    motor().cunoasteSedinta({ rulari: ses.audio.rulari, durata_ms: ses.durata_ms });
  }, [sid, motor, urcaRamase]);

  /** După o reîncărcare: sunetul pornește pe o captură nouă (browserul cere partajarea ecranului doar
   *  imediat după clic). Un al doilea clic, cât pornește primul, nu mai pornește nimic. */
  const reiaDupaReincarcare = useCallback(() => {
    setEroareCiorna("");
    return motor().porneste({ inainte: aduceLaZi, mesajEroare: "Nu s-a putut relua" });
  }, [motor, aduceLaZi]);

  /** „Preia înregistrarea aici”: sunetul pornește din clic, apoi fila așteaptă locul. Fila care
   *  înregistra află la următoarea ei sincronizare, își oprește sunetul, își urcă înregistrarea și își
   *  trimite ultimele fraze, apoi îl predă (fără să înregistreze amândouă deodată: rulările s-ar
   *  suprapune, iar frazele ei de după preluare s-ar pierde). Fila aduce apoi frazele și rulările de
   *  acolo. Dacă nicio filă nu mai ține locul, îl primește pe loc. */
  const preiaAici = useCallback(() => {
    setEroareCiorna("");
    return motor().porneste({
      inainte: async () => {
        setOpresc("Aștept ca cealaltă filă să predea înregistrarea (de obicei, în mai puțin de 15 secunde)…");
        try {
          const t0 = performance.now();
          for (;;) {
            if (motor().dorit === "oprit") return; // pagina s-a închis între timp
            const st = await api.preiaInregistrarea(sid);
            if (st.stare === "ciorna") {
              // cealaltă filă a oprit între timp ședința pentru moment: se continuă de aici
              await api.continua(sid);
              break;
            }
            if (st.predat) break;
            if (performance.now() - t0 > PRELUARE_MS)
              throw new Error(
                "Cealaltă filă nu a predat înregistrarea. Oprește ședința pentru moment din ea sau închide-o, apoi preia din nou de aici."
              );
            await new Promise((ok) => setTimeout(ok, 1000));
          }
        } finally {
          setOpresc("");
        }
        amLocul();
        await aduceLaZi();
      },
      mesajEroare: "Înregistrarea nu a putut fi preluată",
    });
  }, [motor, sid, aduceLaZi, amLocul]);

  /** După oprirea sunetului: pagina nu mai arată nimic din înregistrare. */
  const arataOprit = useCallback(() => {
    setCeas(motor().timp());
    setDeschis(null);
    setProvizoriu({ text: "", cod: "" });
    setNiveluri({ mic: 0, online: 0 });
    setSurseActive({ microfon: false, online: false, avertizari: [] });
    setFluxuriInvitati([]);
    setStareFlux({ stare: "oprit" });
  }, [motor]);

  /** Altă filă a preluat înregistrarea: aici se oprește tot, fără ciornă (ședința merge mai departe
   *  acolo), iar fila doar citește. Dacă fila nouă a și oprit ședința pentru moment, trece în ciornă. */
  const predaInregistrarea = useCallback(
    async (ciornaPeServer: boolean) => {
      const x = r.current;
      if (x.inchidere) return;
      x.inchidere = true;
      try {
        setOpresc("Înregistrarea a trecut în altă filă; opresc sunetul aici…");
        await motor().opreste();
        arataOprit();
        if (ciornaPeServer) {
          x.ciorna = true;
          setCiorna(true);
          laStare.current("ciorna");
        }
        // bucățile de dinainte de preluare urcă mai departe: serverul le primește în rularea începută
        await motor().asteaptaIncarcarea();
      } finally {
        setOpresc("");
        x.inchidere = false;
      }
    },
    [motor, arataOprit]
  );
  useEffect(() => {
    laPreluare.current = predaInregistrarea;
  }, [predaInregistrarea]);

  /** Altă filă a cerut înregistrarea: sunetul se oprește aici, înregistrarea urcă, ultimele fraze
   *  pleacă, apoi locul trece la fila aceea. Ședința rămâne în curs, iar aici doar se citește. */
  const predaLaCerere = useCallback(async () => {
    const x = r.current;
    if (x.inchidere || x.ciorna) return;
    x.inchidere = true;
    try {
      setOpresc("Altă filă preia înregistrarea: opresc sunetul aici…");
      const m = motor();
      await m.opreste();
      arataOprit();
      setOpresc("Termin de încărcat înregistrarea…");
      await m.asteaptaIncarcarea();
      setOpresc("Trimit ultimele fraze…");
      await trimiteTot();
      await api.preda(sid, Math.round(m.timp()));
    } catch {
      // locul expiră oricum în câteva secunde, iar fila care l-a cerut îl primește atunci
    } finally {
      x.altaFila = true;
      setAltaFila(true);
      setOpresc("");
      x.inchidere = false;
    }
  }, [sid, motor, trimiteTot, arataOprit]);
  useEffect(() => {
    laPredare.current = predaLaCerere;
  }, [predaLaCerere]);

  /** Ciorna: la o pauză lungă se oprește tot (sunetul, partajarea ecranului, fluxurile Soniox, ale
   *  invitaților și înregistrarea), iar ședința rămâne la „În ședință”, de unde se continuă. Oprirea
   *  singură, după PAUZA_OPRIRE_MS de pauză, nu mai întreabă. */
  const opresteMomentan = useCallback(async (o: { automat?: boolean } = {}) => {
    const x = r.current;
    if (x.inchidere || x.ciorna) return;
    if (
      !o.automat &&
      !window.confirm(
        "Oprești ședința pentru moment?\n\nSunetul, partajarea ecranului și transcrierea se opresc, iar ce s-a spus până acum rămâne salvat. " +
          "Poți închide pagina: ședința rămâne în listă ca ciornă și o continui de acolo. Când s-a terminat de tot, apasă „Finalizează ședința”."
      )
    )
      return;
    x.inchidere = true;
    setEroareCiorna("");
    try {
      // o pornire în curs se abandonează la primul pas încheiat; ceasul ședinței stă pe loc la ora
      // apăsării, până la continuare: pauza lungă nu intră în durata ședinței
      setOpresc("Opresc înregistrarea…");
      await motor().opreste();
      arataOprit();
      setOpresc("Termin de încărcat înregistrarea…");
      await motor().asteaptaIncarcarea();
      setOpresc("Trimit ultimele fraze…");
      await trimiteTot();
      await api.ciorna(sid, Math.round(motor().timp()));
      x.ciorna = true;
      setCiorna(true);
      setOpritAutomat(!!o.automat);
      p.onStare("ciorna");
    } catch (e) {
      // sunetul e oprit deja; ce n-a ajuns la server pleacă la următoarea încercare
      setEroareCiorna(e instanceof Error ? e.message : "Serverul nu răspunde");
    } finally {
      setOpresc("");
      x.inchidere = false;
    }
  }, [sid, motor, trimiteTot, arataOprit, p]);
  useEffect(() => {
    laPauzaPreaLunga.current = () => opresteMomentan({ automat: true });
  }, [opresteMomentan]);

  /** Din ciornă: întâi sunetul (din clic), apoi ședința trece înapoi pe live, apoi fluxurile. */
  const continuaSedinta = useCallback(() => {
    setEroareCiorna("");
    return motor().porneste({
      inainte: async () => {
        await trimiteTot(); // schimbările din ciornă (traducerea, numele) ajung înaintea fluxului nou
        await api.continua(sid);
        amLocul();
        r.current.ciorna = false;
        setCiorna(false);
        setOpritAutomat(false);
        p.onStare("live");
        // ședința poate fi fost înregistrată până la oprire în altă filă
        await aduceLaZi();
      },
      mesajEroare: "Ședința nu a putut continua",
    });
  }, [motor, trimiteTot, aduceLaZi, sid, p, amLocul]);

  const incheie = useCallback(async () => {
    const x = r.current;
    if (x.inchidere) return;
    if (
      !window.confirm(
        "Finalizezi ședința?\n\nÎnregistrarea se oprește definitiv, iar transcrierea finală pornește pe toată înregistrarea. " +
          "Ședința trece la „După ședință” și nu mai poate continua."
      )
    )
      return;
    x.inchidere = true;
    try {
      setIncheiere("Opresc înregistrarea…");
      await motor().opreste();
      setIncheiere("Termin de încărcat înregistrarea…");
      // finalizarea șterge bucățile de pe disc: întâi urcă ce au lăsat acolo filele închise între timp
      await urcaRamase();
      await motor().asteaptaIncarcarea();
      setIncheiere("Trimit ultimele fraze…");
      await trimiteTot();
      setIncheiere("Pornesc transcrierea finală…");
      const { job_id } = await api.incheie(sid);
      // fragmentele de voce ale vorbitorilor nu mai trebuie nici în pagină (din browser le-a șters api.incheie)
      void recunoastere().banca.sterge();
      p.onIncheiat(job_id);
    } catch (e) {
      x.inchidere = false;
      setIncheiere("");
      setServer(e instanceof Error ? e.message : "Finalizarea a eșuat; reîncearcă.");
    }
  }, [sid, motor, trimiteTot, p, recunoastere, urcaRamase]);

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
          {s0.acord && <span className="text-slate-400"> · acord la {oraLocala(s0.acord.ora)}</span>}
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
                titlu="Invită pe email sau cu linkul ședinței oameni fără cont, care văd doar traducerea live, fiecare în limba lui"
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
                  partener={s0.partener.nume}
                  subiect={s0.subiect}
                  onSchimbat={schimbaInvitatii}
                  onInchide={() => setPanouInvitati(false)}
                />
              )}
            </span>
          )}
          {p.mod === "live" && motorActiv && !ciorna && (
            <Buton mic tip="tertiar" onClick={comutaPauza} disabled={!!opresc || !!incheiere}>
              {pauza ? "▶ Reia" : "⏸ Pauză"}
            </Buton>
          )}
          {p.mod === "live" && !ciorna && !(altaFila && !motorActiv) && (
            <Buton
              mic
              tip="tertiar"
              onClick={() => void opresteMomentan()}
              disabled={!!opresc || !!incheiere}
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
            disabled={!!incheiere || !!opresc || (altaFila && !motorActiv && !ciorna)}
            titlu={
              altaFila && !motorActiv && !ciorna
                ? "Ședința se înregistrează în altă filă: finalizeaz-o de acolo sau preia înregistrarea aici."
                : "Ședința s-a terminat de tot: trece la „După ședință”, cu transcrierea finală și minuta."
            }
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
      {p.mod === "live" && pauza && pauzaLunga && !ciorna && !opresc && !incheiere && (
        <Mesaj ton="atentie">
          Pauza ține de mai bine de 5 minute. Cât ține pauza, transcrierea rămâne pornită și se plătește. Pentru o pauză lungă,
          oprește ședința pentru moment: ce s-a spus rămâne salvat și continui când vreți. Dacă pauza ajunge la 30 de minute, ședința
          se oprește singură pentru moment.{" "}
          <button type="button" className="underline font-semibold" onClick={() => void opresteMomentan()}>
            ⏹ Oprește pentru moment
          </button>
        </Mesaj>
      )}
      {ciorna && !incheiere && (
        <Mesaj ton="atentie">
          {opritAutomat && <>Pauza a ajuns la 30 de minute, așa că ședința s-a oprit singură pentru moment, ca să nu se mai plătească transcrierea. </>}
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
      {p.mod === "live" && altaFila && !motorActiv && !incheiere && !ciorna && !opresc && (
        <Mesaj ton="atentie">
          Ședința se înregistrează acum în altă filă sau pe alt dispozitiv, așa că aici doar o citești: vezi ce era salvat la
          deschiderea paginii, iar frazele noi apar acolo. Dacă vrei să înregistrezi de aici (de exemplu, ai lăsat celălalt laptop
          pornit), preia înregistrarea: cealaltă filă se oprește singură în câteva secunde, cu tot ce a înregistrat, iar ședința
          continuă de aici.{" "}
          <button type="button" className="underline font-semibold disabled:no-underline disabled:opacity-70" disabled={reiau} onClick={() => void preiaAici()}>
            {reiau ? "Pornesc înregistrarea…" : "Preia înregistrarea aici"}
          </button>
        </Mesaj>
      )}
      {p.mod === "live" && !altaFila && !motorActiv && !incheiere && !ciorna && !opresc && !eroareCiorna && (
        <Mesaj ton="atentie">
          Ședința e în curs, dar sunetul e oprit (de exemplu, după o reîncărcare a paginii). Transcrierea de până acum e salvată.{" "}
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
      {ramase > 0 && (
        <Mesaj>
          Urc înregistrarea rămasă pe calculator de data trecută ({ramase === 1 ? "o bucată" : `${ramase} bucăți`} de câte cel mult 30 s)…
        </Mesaj>
      )}
      {incarcareBlocata && (
        <Mesaj ton="atentie">
          Înregistrarea nu poate urca acum (fără conexiune). Bucățile se păstrează pe calculator și urcă singure când revine
          internetul; dacă închizi pagina, urcă la următoarea deschidere a ședinței.
        </Mesaj>
      )}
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
          radacina={radacina}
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
          documenteContext={s0.context.documente}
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
            const x = r.current;
            x.deMana.add(cod);
            if (cu) x.unite.set(cod, cu);
            else x.unite.delete(cod);
            setVorbitoriServer((v) => v.map((y) => (y.cod === cod ? { ...y, unit_cu: cu, unit_auto: false } : y)));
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
