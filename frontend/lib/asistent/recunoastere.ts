// Recunoașterea vorbitorilor după o continuare.
//
// Un flux Soniox nou (după „Continuă”, o reîncărcare, schimbarea limbii) își numerotează vorbitorii de
// la capăt, iar pagina le dă coduri noi. Când un cod nou are ~5 s de vorbire, aici se deschid două
// fluxuri scurte, în paralel, cu același sunet trimis în rafală: fragmentele vorbitorilor cunoscuți
// (din banca de voci, voci.ts) și vocea nouă — o dată fragmentele întâi, o dată vocea întâi. Dacă
// vocea nouă primește eticheta unui singur fragment, e acel vorbitor. Codul nou se unește cu cel vechi
// doar când ambele ordini arată același cod: pe Soniox real, o voce nouă pusă după fragmente a fost
// luată o dată drept o voce asemănătoare deja auzită, iar ordinea inversă a prins greșeala (proba din
// 23.12.2026). Altfel nu se unește nimic, ca până acum („Unește cu Vn” rămâne la îndemână).
//
// Fluxul principal nu primește nimic în plus, deci textul live și traducerea nu întârzie. Un flux
// scurt costă cât sunetul lui (~20 s), iar secundele intră în costul ședinței.
import type { CheieSoniox } from "./soniox";
import type { BancaVoci, IntrareVoce } from "./voci";

/** Câtă voce nouă (sunetul păstrat în bancă) trebuie înainte de recunoaștere. */
export const VOCE_MIN_MS = 5000;
/** Un vorbitor cunoscut cu mai puțin sunet nu e candidat. */
const CANDIDAT_MIN_MS = 3000;
/** Cei mai recenți vorbitori cunoscuți: rafala rămâne scurtă. */
const CANDIDATI_MAX = 6;
/** După un răspuns neclar se mai încearcă o dată, după încă atâta vorbire. */
const REINCERCARE_MS = 10_000;
const INCERCARI_MAX = 2;
const LINISTE_INTRE_MS = 300;
const LINISTE_FINAL_MS = 1000;
const MIN_TOKENI_VOCE = 8;
const MIN_TOKENI_FRAGMENT = 5;
const PURITATE_MIN = 0.8;
const ESANTIOANE_MS = 16;
const BUCATA = 1600;

export type Ordine = "fragmente" | "voce";
export type Piesa = { rol: "fragment" | "voce" | "liniste"; cod?: string; s0: number; s1: number };
export type Plan = { pcm: Int16Array; piese: Piesa[]; ms: number };
export type Candidat = { cod: string; bucati: Int16Array[] };
export type Hotarare = { rezultat: "cod"; cod: string } | { rezultat: "nou" } | { rezultat: "neclar"; motiv: string };
export type TokenRecunoastere = { start: number; speaker: string };
export type Ascultare = { tokeni: TokenRecunoastere[]; secunde: number; eroare?: string };
/** Oprirea fluxurilor scurte ale unei recunoașteri; `trimisMs` = sunetul plecat deja spre Soniox. */
export type Semnal = { oprit: boolean; inchide: (() => void)[]; trimisMs?: number };

type WsMinim = {
  binaryType: string;
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(d: string | ArrayBuffer): void;
  close(): void;
};
export type CtorWs = new (url: string, protocoale?: string[]) => WsMinim;

/** Sunetul unui flux scurt: fragmentele și vocea nouă, despărțite de liniște, plus liniște la coadă. */
export function planifica(fragmente: Candidat[], voce: Int16Array[], ordine: Ordine): Plan {
  const parti: { rol: Piesa["rol"]; cod?: string; pcm: Int16Array }[] = [];
  const liniste = (ms: number) => parti.push({ rol: "liniste", pcm: new Int16Array(ms * ESANTIOANE_MS) });
  const puneFragmente = () => {
    let prima = true;
    for (const f of fragmente)
      for (const b of f.bucati) {
        if (!prima) liniste(LINISTE_INTRE_MS);
        prima = false;
        parti.push({ rol: "fragment", cod: f.cod, pcm: b });
      }
  };
  const puneVocea = () =>
    voce.forEach((b, i) => {
      if (i) liniste(LINISTE_INTRE_MS);
      parti.push({ rol: "voce", pcm: b });
    });
  if (ordine === "fragmente") {
    puneFragmente();
    liniste(LINISTE_INTRE_MS);
    puneVocea();
  } else {
    puneVocea();
    liniste(LINISTE_INTRE_MS);
    puneFragmente();
  }
  liniste(LINISTE_FINAL_MS);
  const pcm = new Int16Array(parti.reduce((s, x) => s + x.pcm.length, 0));
  const piese: Piesa[] = [];
  let i = 0;
  for (const x of parti) {
    pcm.set(x.pcm, i);
    const s0 = i / ESANTIOANE_MS;
    i += x.pcm.length;
    piese.push({ rol: x.rol, ...(x.cod ? { cod: x.cod } : {}), s0, s1: i / ESANTIOANE_MS });
  }
  return { pcm, piese, ms: i / ESANTIOANE_MS };
}

function eticheta(m: Map<string, number>): { eticheta: string | null; n: number; puritate: number } {
  let n = 0;
  let max = 0;
  let e: string | null = null;
  for (const [k, v] of m) {
    n += v;
    if (v > max) [max, e] = [v, k];
  }
  return { eticheta: e, n, puritate: n ? max / n : 0 };
}

/** Ce spune un flux scurt despre vocea nouă: e un vorbitor cunoscut, e cineva nou, sau nu se știe. */
export function hotaraste(tokeni: TokenRecunoastere[], piese: Piesa[]): Hotarare {
  const numara = (alege: (p: Piesa) => boolean) => {
    const m = new Map<string, number>();
    for (const p of piese) if (alege(p)) for (const t of tokeni) if (t.start >= p.s0 && t.start < p.s1) m.set(t.speaker, (m.get(t.speaker) ?? 0) + 1);
    return m;
  };
  const voce = eticheta(numara((p) => p.rol === "voce"));
  if (voce.n < MIN_TOKENI_VOCE) return { rezultat: "neclar", motiv: "prea puțin text în vocea nouă" };
  if (voce.puritate < PURITATE_MIN) return { rezultat: "neclar", motiv: "vocea nouă are mai multe etichete" };
  const coduri = [...new Set(piese.filter((p) => p.rol === "fragment").map((p) => p.cod as string))];
  const fr = coduri.map((cod) => ({ cod, ...eticheta(numara((p) => p.rol === "fragment" && p.cod === cod)) }));
  const clar = (f: (typeof fr)[number]) => f.n >= MIN_TOKENI_FRAGMENT && f.puritate >= PURITATE_MIN;
  const aceeasi = fr.filter((f) => f.eticheta === voce.eticheta);
  if (!aceeasi.length) {
    return fr.every(clar) ? { rezultat: "nou" } : { rezultat: "neclar", motiv: "un fragment fără etichetă clară" };
  }
  if (aceeasi.length > 1) return { rezultat: "neclar", motiv: "eticheta vocii e pe mai multe fragmente" };
  if (!clar(aceeasi[0])) return { rezultat: "neclar", motiv: "fragmentul potrivit e neclar" };
  return { rezultat: "cod", cod: aceeasi[0].cod };
}

/** Unirea: doar când ambele ordini arată același vorbitor cunoscut. */
export function combina(a: Hotarare, b: Hotarare): string | null {
  return a.rezultat === "cod" && b.rezultat === "cod" && a.cod === b.cod ? a.cod : null;
}

/**
 * Un flux scurt: cheia lui, configurația, tot sunetul în rafală, sfârșitul, apoi tokenii finali.
 * Soniox taxează sunetul primit, iar aici el pleacă tot la deschidere: un flux deschis costă tot
 * planul, chiar dacă se întrerupe înainte de răspuns.
 */
export async function asculta(o: {
  cheie: () => Promise<CheieSoniox>;
  config: Record<string, unknown>;
  plan: Plan;
  ws?: CtorWs;
  semnal?: Semnal;
  asteptareMs?: number;
}): Promise<Ascultare> {
  let k: CheieSoniox;
  try {
    k = await o.cheie();
  } catch {
    return { tokeni: [], secunde: 0, eroare: "cheie" };
  }
  if (o.semnal?.oprit) return { tokeni: [], secunde: 0, eroare: "oprit" };
  const W = o.ws ?? (globalThis as unknown as { WebSocket: CtorWs }).WebSocket;
  return new Promise<Ascultare>((gata) => {
    const tokeni: TokenRecunoastere[] = [];
    let trimisMs = 0;
    let terminat = false;
    let ceas: ReturnType<typeof setTimeout> | null = null;
    let ws: WsMinim | null = null;
    const incheie = (eroare?: string) => {
      if (terminat) return;
      terminat = true;
      if (ceas) clearTimeout(ceas);
      try {
        ws?.close();
      } catch {
        // deja închis
      }
      gata({ tokeni, secunde: trimisMs / 1000, ...(eroare ? { eroare } : {}) });
    };
    try {
      ws = new W(k.ws_url, ["soniox-api-key", k.api_key]);
    } catch {
      gata({ tokeni: [], secunde: 0, eroare: "conexiune" });
      return;
    }
    const w = ws;
    ceas = setTimeout(() => incheie("timp"), o.asteptareMs ?? o.plan.ms + 30_000);
    o.semnal?.inchide.push(() => incheie("oprit"));
    w.binaryType = "arraybuffer";
    w.onopen = () => {
      if (terminat) return;
      w.send(
        JSON.stringify({
          model: k.model,
          audio_format: "pcm_s16le",
          sample_rate: 16000,
          num_channels: 1,
          ...o.config,
          enable_speaker_diarization: true,
        })
      );
      for (let i = 0; i < o.plan.pcm.length; i += BUCATA) {
        const b = o.plan.pcm.subarray(i, i + BUCATA);
        w.send(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      }
      w.send("");
      trimisMs = o.plan.ms;
      if (o.semnal) o.semnal.trimisMs = (o.semnal.trimisMs ?? 0) + o.plan.ms;
    };
    w.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      let m: { tokens?: Record<string, unknown>[]; finished?: boolean; error_code?: unknown };
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.error_code) return incheie(`soniox ${String(m.error_code)}`);
      for (const t of m.tokens ?? []) {
        const text = String(t.text ?? "").trim();
        if (!t.is_final || t.translation_status === "translation" || text === "<fin>" || text === "<end>") continue;
        if (typeof t.start_ms !== "number" || typeof t.speaker !== "string") continue;
        tokeni.push({ start: t.start_ms, speaker: t.speaker });
      }
      if (m.finished) incheie();
    };
    w.onerror = () => incheie("conexiune");
    w.onclose = () => incheie("închis");
  });
}

/** Ce dă fluxul principal recunoașterii. */
export type ContextFlux = {
  cheie: () => Promise<CheieSoniox>;
  /** Configurația fluxului principal acum (limbile); traducerea nu trece mai departe. */
  config: () => Record<string, unknown>;
  /** Codurile pe care le dă acum conexiunea principală: vocea nouă nu poate fi a lor. */
  active: () => string[];
  /** Secundele Soniox ale fluxurilor scurte. */
  platit: (secunde: number) => void;
};

/** Configurația unui flux scurt: limbile fluxului principal, fără traducere și fără detecția frazei. */
function configRecunoastere(c: Record<string, unknown>): Record<string, unknown> {
  const r = { ...c };
  delete r.translation;
  delete r.enable_endpoint_detection;
  return r;
}

type Asteptare = { incercari: number; total: number };
type Lucru = { ctx: ContextFlux; semnal: Semnal; platit: boolean };

/** Ce folosește fluxul principal din recunoaștere (soniox.ts). */
export type LegaturaFlux = Pick<Recunoastere, "leaga" | "pcm" | "token" | "codNou" | "inchide" | "opreste">;

/**
 * Recunoașterea de-a lungul ședinței: trăiește cât pagina, ca banca de voci, și se leagă de fiecare
 * flux nou (`leaga`). Fluxul îi spune ce sună, ce tokeni finali vin, ce coduri noi a dat, când e pauză
 * și când se oprește; ea pornește câte o recunoaștere pe rând.
 */
export class Recunoastere {
  readonly banca: BancaVoci;
  private ctx: ContextFlux | null = null;
  private asteapta = new Map<string, Asteptare>();
  private lucru: Lucru | null = null;

  constructor(
    private readonly o: {
      banca: BancaVoci;
      /** Codul la care duce unirea (cel de bază); un cod neunit duce la el însuși. */
      codEfectiv: (cod: string) => string;
      onRecunoscut: (cod: string, tinta: string) => void;
      ws?: CtorWs;
    }
  ) {
    this.banca = o.banca;
  }

  /** Un flux nou: codurile noi de pe el se recunosc față de ce știe banca. */
  leaga(ctx: ContextFlux): void {
    this.opreste();
    this.ctx = ctx;
    // ce a strâns între timp altă filă (o predare) sau pagina dinaintea unei reîncărcări
    void this.banca.incarca();
  }

  pcm(pcm: Int16Array, ms: number): void {
    if (this.banca.pcm(pcm, ms)) this.verifica();
  }

  token(cod: string, start: number, end: number): void {
    if (this.banca.token(cod, start, end)) this.verifica();
  }

  /** Un cod dat de flux fără să se lege de unul vechi (fără voturi). */
  codNou(cod: string): void {
    if (this.ctx) this.asteapta.set(cod, { incercari: 0, total: 0 });
  }

  /** Pauză: replica deschisă intră în bancă. */
  inchide(): void {
    if (this.banca.inchide()) this.verifica();
  }

  /** Fluxul se oprește: replica deschisă intră în bancă, iar recunoașterea în curs se întrerupe. */
  opreste(): void {
    this.banca.inchide();
    const l = this.lucru;
    if (l) {
      l.semnal.oprit = true;
      for (const f of l.semnal.inchide.splice(0)) f();
      // fluxul principal își lasă secundele în bază imediat după oprire: plata nu poate aștepta răspunsul
      if (!l.platit) {
        l.platit = true;
        l.ctx.platit((l.semnal.trimisMs ?? 0) / 1000);
      }
    }
    this.lucru = null;
    this.ctx = null;
    this.asteapta.clear();
  }

  private verifica(): void {
    const ctx = this.ctx;
    if (this.lucru || !ctx) return;
    for (const [cod, st] of this.asteapta) {
      if (this.o.codEfectiv(cod) !== cod) {
        this.asteapta.delete(cod); // unit între timp, de mână
        continue;
      }
      if (this.banca.ms(cod) < VOCE_MIN_MS) continue;
      const total = this.banca.totalMs(cod);
      if (st.incercari > 0 && total < st.total + REINCERCARE_MS) continue;
      const candidati = this.candidati(cod, ctx);
      if (!candidati.length) {
        this.asteapta.delete(cod);
        continue;
      }
      st.incercari++;
      st.total = total;
      this.porneste(cod, st, candidati, ctx);
      return;
    }
  }

  /** Vorbitorii cunoscuți, câte unul pe persoană (cu fragmentul ei cel mai nou), fără cei de pe conexiune. */
  private candidati(cod: string, ctx: ContextFlux): Candidat[] {
    const ef = (c: string) => this.o.codEfectiv(c);
    const exclusi = new Set([ef(cod), ...ctx.active().map(ef)]);
    const pePersoana = new Map<string, IntrareVoce>();
    for (const c of this.banca.coduri()) {
      const radacina = ef(c);
      const x = this.banca.fragment(c);
      if (exclusi.has(radacina) || !x || this.banca.ms(c) < CANDIDAT_MIN_MS) continue;
      const y = pePersoana.get(radacina);
      if (!y || y.actualizat < x.actualizat) pePersoana.set(radacina, x);
    }
    return [...pePersoana.entries()]
      .sort((a, b) => b[1].actualizat - a[1].actualizat)
      .slice(0, CANDIDATI_MAX)
      .reverse()
      .map(([radacina, x]) => ({ cod: radacina, bucati: x.bucati.map((b) => b.pcm) }));
  }

  private porneste(cod: string, st: Asteptare, candidati: Candidat[], ctx: ContextFlux): void {
    const voce = (this.banca.fragment(cod)?.bucati ?? []).map((b) => b.pcm);
    const config = configRecunoastere(ctx.config());
    const planuri = (["fragmente", "voce"] as const).map((ordine) => planifica(candidati, voce, ordine));
    const semnal: Semnal = { oprit: false, inchide: [] };
    const lucru: Lucru = { ctx, semnal, platit: false };
    this.lucru = lucru;
    void (async () => {
      const rez = await Promise.all(planuri.map((plan) => asculta({ cheie: ctx.cheie, config, plan, ws: this.o.ws, semnal })));
      if (!lucru.platit) {
        lucru.platit = true;
        ctx.platit(rez.reduce((s, r) => s + r.secunde, 0));
      }
      if (semnal.oprit) return;
      const h = rez.map((r, i): Hotarare => (r.eroare ? { rezultat: "neclar", motiv: r.eroare } : hotaraste(r.tokeni, planuri[i].piese)));
      const gasit = combina(h[0], h[1]);
      // ținta poate fi unită de mână între timp, iar serverul urmează unirea un singur pas
      const tinta = gasit && this.o.codEfectiv(gasit);
      if (tinta && tinta !== cod && this.o.codEfectiv(cod) === cod) {
        this.asteapta.delete(cod);
        this.o.onRecunoscut(cod, tinta);
      } else if ((h[0].rezultat === "nou" && h[1].rezultat === "nou") || st.incercari >= INCERCARI_MAX) {
        this.asteapta.delete(cod);
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (this.lucru === lucru) this.lucru = null;
        this.verifica();
      });
  }
}
