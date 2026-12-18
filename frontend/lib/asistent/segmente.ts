// Frazele ședinței din cuvintele finale ale motorului — aceleași reguli ca în
// backend/asistent/transcriere.py: alt vorbitor, o pauză lungă sau o frază prea lungă încheiată
// cu punct încep un segment nou. Plus calculele care nu au nevoie de model: propunerea de limbă
// și sursa fiecărei fraze (microfon sau ședința online).
import type { Segment } from "./tipuri";

export const PRAG_NESIGUR = 0.55;
const PAUZA_MS = 1200;
const MAX_SEGMENT_MS = 25000;
const INCHIDE_DUPA_LINISTE_MS = 2500;

export type TokenSesiune = {
  text: string;
  start: number; // ms în ședință
  end: number;
  conf: number;
  v: string; // codul vorbitorului (V1, V2…)
  limba: string;
};

type Cuvant = TokenSesiune;

// Câte fraze închise mai pot primi traducere. Soniox traduce „pe bucăți, în ordine”, fără ore pe
// tokenii de traducere; o traducere nu ajunge mai târziu de câteva fraze după original.
const FRAZE_IN_ASTEPTARE = 10;
// O frază cu atât mai puțin text e „tradusă” după prima bucată de traducere („Evet.” → „Da.”).
const FRAZA_SCURTA = 12;

export class Asamblor {
  private curent: Cuvant[] = [];
  private ultimaActivitate = 0;
  private n: number;
  /** Frazele închise recent, aceleași obiecte ca în lista paginii: traducerea le completează pe loc. */
  private recente: Segment[] = [];
  private tradDeschis = "";
  /** Unde a ajuns traducerea: o frază închisă, fraza deschisă sau nicăieri încă. */
  private indicator: Segment | "deschis" | null = null;

  constructor(
    nStart: number,
    private readonly cb: {
      segment: (s: Segment) => void;
      /** O frază deja închisă a primit (încă o bucată de) traducere. */
      traducereActualizata: (s: Segment) => void;
      sursa: (start: number, end: number) => string;
      subiect: () => string;
      /** Limba în care se traduce acum ("" = fără traducere). */
      tinta: () => string;
    }
  ) {
    this.n = nStart;
  }

  get urmatorulN(): number {
    return this.n + 1;
  }

  /** Un token final de vorbire. Bucățile de cuvânt („Mer”, „haba”) se lipesc; spațiul începe un cuvânt nou. */
  token(t: TokenSesiune): void {
    const text = t.text;
    if (!text.trim() || text.trim() === "<fin>" || text.trim() === "<end>") return;
    this.ultimaActivitate = Date.now();
    const ultim = this.curent[this.curent.length - 1];
    if (ultim && !/^\s/.test(text) && t.v === ultim.v) {
      ultim.text += text;
      ultim.end = Math.max(ultim.end, t.end);
      ultim.conf = Math.min(ultim.conf, t.conf);
      return;
    }
    if (ultim) {
      const durata = t.end - this.curent[0].start;
      if (
        t.v !== ultim.v ||
        t.start - ultim.end >= PAUZA_MS ||
        (durata >= MAX_SEGMENT_MS && /[.?!…]$/.test(ultim.text)) ||
        durata >= 2 * MAX_SEGMENT_MS
      ) {
        this.inchide();
      }
    }
    this.curent.push({ ...t, text: text.trim() });
  }

  /**
   * O bucată de traducere. Soniox o trimite după vorbirea pe care o traduce și în aceeași ordine,
   * dar fără ore și fără legătură cu fraza: între timp poate începe să vorbească altcineva.
   * De aceea traducerea merge la fraza în limba ei sursă (`source_language`), iar indicatorul
   * doar înaintează: trece la fraza următoare în aceeași limbă abia când cea curentă e tradusă
   * în mare parte. Așa, în ședințele turcă ↔ română, traducerea vorbitorului turc nu ajunge pe
   * rândul românului care a intrat peste el.
   */
  traducere(text: string, limbaSursa = ""): void {
    if (!text) return;
    const lista: (Segment | null)[] = [...this.recente];
    if (this.curent.length) lista.push(null); // null = fraza încă deschisă
    if (!lista.length) return;
    const limbi = (c: Segment | null) => (c ? c.limbi ?? [c.limba] : this.limbiDeschis());
    const textul = (c: Segment | null) => (c ? c.text : this.curent.map((x) => x.text).join(" "));
    const tradul = (c: Segment | null) => (c ? c.trad ?? "" : this.tradDeschis);
    const tinta = this.cb.tinta();
    const eligibila = (c: Segment | null) => {
      const l = limbi(c).filter(Boolean);
      if (limbaSursa) return l.includes(limbaSursa);
      return !(l.length === 1 && l[0] === tinta); // fără limba sursă: sărim doar frazele deja în limba țintă
    };
    const tradusa = (c: Segment | null) => {
      const tr = tradul(c);
      return !!tr && (textul(c).length <= FRAZA_SCURTA || tr.replace(/\s+/g, " ").length >= 0.7 * textul(c).length);
    };
    const eligibile = lista.map((c, k) => (eligibila(c) ? k : -1)).filter((k) => k >= 0);
    let k: number;
    if (!eligibile.length) {
      k = lista.length - 1; // nicio potrivire: ca înainte, la ultima frază
    } else {
      const acum = this.indicator === null ? -1 : this.indicator === "deschis" ? lista.indexOf(null) : lista.indexOf(this.indicator);
      if (acum >= 0 && eligibile.includes(acum)) {
        const urm = eligibile.find((x) => x > acum);
        k = urm !== undefined && tradusa(lista[acum]) ? urm : acum;
      } else {
        k =
          eligibile.find((x) => x > acum && !tradul(lista[x])) ??
          eligibile.find((x) => !tradul(lista[x])) ??
          eligibile[eligibile.length - 1];
      }
    }
    const c = lista[k];
    if (c === null) {
      this.tradDeschis += text;
      this.indicator = "deschis";
    } else {
      c.trad = (c.trad ?? "") + text;
      this.indicator = c;
      this.cb.traducereActualizata(c);
    }
  }

  private limbiDeschis(): string[] {
    return [...new Set(this.curent.map((c) => c.limba).filter(Boolean))];
  }

  /** Închide fraza deschisă dacă a tăcut destul. Se cheamă periodic. */
  verificaLiniste(): void {
    if (this.curent.length && Date.now() - this.ultimaActivitate >= INCHIDE_DUPA_LINISTE_MS) this.inchide();
  }

  inchide(): void {
    if (!this.curent.length) return;
    const s = this.construieste(this.curent, ++this.n);
    this.curent = [];
    this.tradDeschis = "";
    if (this.indicator === "deschis") this.indicator = s;
    this.recente.push(s);
    if (this.recente.length > FRAZE_IN_ASTEPTARE) {
      const iesita = this.recente.shift();
      if (this.indicator === iesita) this.indicator = null;
    }
    this.cb.segment(s);
  }

  /** Fraza încă deschisă, pentru afișare. */
  deschis(): Segment | null {
    return this.curent.length ? this.construieste(this.curent, this.n + 1) : null;
  }

  private construieste(cuv: Cuvant[], n: number): Segment {
    let text = "";
    const nesigure: [number, number, number][] = [];
    cuv.forEach((c, i) => {
      if (i) text += " ";
      if (c.conf < PRAG_NESIGUR) nesigure.push([text.length, text.length + c.text.length, Math.round(c.conf * 100) / 100]);
      text += c.text;
    });
    const limbi = new Map<string, number>();
    for (const c of cuv) if (c.limba) limbi.set(c.limba, (limbi.get(c.limba) ?? 0) + 1);
    let limba = "";
    let max = 0;
    limbi.forEach((k, l) => {
      if (k > max) {
        max = k;
        limba = l;
      }
    });
    const start = cuv[0].start;
    const end = cuv[cuv.length - 1].end;
    return {
      n,
      v: cuv[0].v,
      start,
      end,
      limba,
      limbi: [...limbi.keys()],
      text,
      trad: this.tradDeschis,
      nesigure,
      sursa: this.cb.sursa(start, end),
      subiect: this.cb.subiect(),
    };
  }
}

/** „Treci pe <limbă>?”: în ultimele 2,5 minute, majoritatea cuvintelor finale sunt în altă limbă. */
export function sugestieLimba(segmente: Segment[], limbaCurenta: string, acumMs: number): string | null {
  const prag = acumMs - 150_000;
  const numar = new Map<string, number>();
  let total = 0;
  for (let i = segmente.length - 1; i >= 0; i--) {
    const s = segmente[i];
    if (s.end < prag) break;
    if (!s.limba) continue;
    const k = s.text.split(/\s+/).length;
    numar.set(s.limba, (numar.get(s.limba) ?? 0) + k);
    total += k;
  }
  if (total < 40) return null;
  let top = "";
  let max = 0;
  numar.forEach((k, l) => {
    if (k > max) {
      max = k;
      top = l;
    }
  });
  return top && top !== limbaCurenta && max / total >= 0.6 ? top : null;
}

/** Nivelurile celor două surse, la fiecare ~100 ms, ca să estimăm de unde vine fiecare voce. */
export class Niveluri {
  private t: number[] = [];
  private mic: number[] = [];
  private online: number[] = [];

  adauga(ms: number, mic: number, online: number): void {
    this.t.push(ms);
    this.mic.push(mic);
    this.online.push(online);
    if (this.t.length > 200_000) {
      this.t.splice(0, 50_000);
      this.mic.splice(0, 50_000);
      this.online.splice(0, 50_000);
    }
  }

  /** „microfon”, „online” sau "" (nu se poate spune) pentru intervalul dat. */
  sursa(start: number, end: number): string {
    let a = 0;
    let b = 0;
    let n = 0;
    for (let i = this.t.length - 1; i >= 0 && this.t[i] >= start - 200; i--) {
      if (this.t[i] > end + 200) continue;
      a += this.mic[i];
      b += this.online[i];
      n++;
    }
    if (!n || (a < 1e-4 && b < 1e-4)) return "";
    if (a > b * 1.6) return "microfon";
    if (b > a * 1.6) return "online";
    return "";
  }
}

/** Cuvintele unui segment, cu cele nesigure marcate, pentru afișare. */
export function bucatiText(s: Segment): { text: string; nesigur: boolean; conf: number }[] {
  const rez: { text: string; nesigur: boolean; conf: number }[] = [];
  let poz = 0;
  for (const [a, b, c] of s.nesigure ?? []) {
    if (a > poz) rez.push({ text: s.text.slice(poz, a), nesigur: false, conf: 1 });
    rez.push({ text: s.text.slice(a, b), nesigur: true, conf: c });
    poz = b;
  }
  if (poz < s.text.length) rez.push({ text: s.text.slice(poz), nesigur: false, conf: 1 });
  return rez;
}
