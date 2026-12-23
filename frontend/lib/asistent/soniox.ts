// Fluxul live spre Soniox (WebSocket), cu tot ce cere designul §6.4:
//  - cheie temporară de la backend (cheia adevărată nu ajunge în browser);
//  - comutarea limbii sau a traducerii redeschide fluxul FĂRĂ pierdere de sunet: noul flux
//    pornește cu câteva secunde înainte să se închidă cel vechi, pe același sunet;
//  - în acele secunde, vorbitorii noului flux se leagă de codurile vechi (V1, V2…) după cine
//    vorbea în același timp; ce nu se leagă primește cod nou (în listă apare „Unește cu Vn”);
//  - la o cădere de rețea sau la limita de 300 de minute, fluxul se redeschide singur, oricât ar
//    lipsi conexiunea, iar ultimele secunde se retrimit dintr-un tampon, ca să nu rămână goluri;
//  - la pauză nu se trimite sunet, doar „keepalive”; vorbirea rămasă provizorie se încheie întâi
//    cu „finalize”, ca fraza din clipa pauzei să vină întreagă;
//  - recunoașterea vorbitorilor (opțională, recunoastere.ts) primește sunetul, tokenii finali și
//    codurile noi, ca după o continuare să lege codul nou al unui vorbitor vechi de cel vechi.
import type { LegaturaFlux } from "./recunoastere";
import type { TokenSesiune } from "./segmente";

type TokenRT = {
  text: string;
  start_ms?: number;
  end_ms?: number;
  confidence?: number;
  is_final?: boolean;
  speaker?: string;
  language?: string;
  translation_status?: string;
  /** Doar pe tokenii de traducere: limba vorbirii pe care o traduc. */
  source_language?: string;
};

type MesajRT = {
  tokens?: TokenRT[];
  final_audio_proc_ms?: number;
  finished?: boolean;
  error_code?: number;
  error_type?: string;
  error_message?: string;
};

export type CheieSoniox = { api_key: string; ws_url: string; model: string; config: Record<string, unknown> };
export type StareFlux = "conectare" | "live" | "reconectare" | "eroare" | "oprit";

type Conexiune = {
  id: number;
  ws: WebSocket | null;
  deschisa: boolean;
  trimisMs: number;
  asteptatMs: number;
  ancore: [number, number][];
  harta: Map<string, string>;
  voturi: Map<string, Map<string, number>>;
  acceptaDe: number;
  acceptaPana: number;
  pornitLa: number;
  planificata: boolean;
  terminata: boolean;
  coada: { ms: number; pcm: Int16Array }[];
};

const SUPRAPUNERE_MS = 3000;
const LIMITA_CONEXIUNE_MS = 290 * 60_000;
const INEL_MS = 30_000;
const BUCATA_MS = 100;
/** Liniștea dinaintea lui „finalize” (Soniox cere ~200 ms, altfel scade precizia), în bucăți de 100 ms. */
const LINISTE_FINALIZARE = 3;
/** Cât așteaptă pauza marcajul „<fin>” înainte să închidă fraza oricum. */
const FINALIZARE_MS = 2500;

export class FluxTranscriere {
  private cons: Conexiune[] = [];
  private nextId = 1;
  private inel: { ms: number; pcm: Int16Array }[] = [];
  private istoric: TokenSesiune[] = [];
  private config: Record<string, unknown> = {};
  private model = "stt-rt-v6";
  private url = "";
  private oprit = false;
  private inPauza = false;
  private ceas: ReturnType<typeof setInterval> | null = null;
  private ultimFinalMs = 0;
  private incercari = 0;
  /** Pauza care așteaptă „<fin>” după „finalize”. */
  private laFin: (() => void) | null = null;
  /** Conexiunea principală din clipa opririi: traducerea ultimelor cuvinte vine pe ea, după ce s-a
   *  anunțat sfârșitul sunetului (și conexiunea nu mai e „principală”). */
  private principalaLaOprire: Conexiune | null = null;
  /** Secundele de sunet trimise, plus pauzele încheiate. */
  private secundePlatite = 0;
  /** Clipa (după `acum`) în care a început pauza în curs; null în afara pauzei. */
  private pauzaDe: number | null = null;
  secundeTraducere = 0;

  constructor(
    private readonly opt: {
      cheie: () => Promise<CheieSoniox>;
      timp: () => number;
      /** Ceasul de perete, în ms (implicit performance.now), pentru durata pauzelor. */
      acum?: () => number;
      codNou: () => string;
      onToken: (t: TokenSesiune) => void;
      onTraducere: (text: string, limbaSursa: string) => void;
      onProvizoriu: (text: string, cod: string) => void;
      onStare: (stare: StareFlux, mesaj?: string) => void;
      /** Recunoașterea vorbitorilor după voce; trăiește peste fluxuri, iar fiecare flux nou se leagă de ea. */
      recunoastere?: LegaturaFlux;
    }
  ) {}

  get traducere(): string {
    const t = this.config.translation as { target_language?: string } | undefined;
    return t?.target_language ?? "";
  }

  /**
   * Secundele pe care le plătește Soniox: sunetul trimis și pauzele. Soniox taxează tot timpul cât
   * fluxul e deschis, iar în pauză fluxul rămâne deschis (cu „keepalive”). Pauza în curs se numără
   * pe loc. Traducerea se plătește după textul tradus, deci pauza nu intră în secundeTraducere.
   */
  get secundeLive(): number {
    return this.secundePlatite + (this.pauzaDe === null ? 0 : (this.acum() - this.pauzaDe) / 1000);
  }

  async porneste(config: Record<string, unknown>): Promise<void> {
    this.config = { ...config };
    this.oprit = false;
    this.opt.recunoastere?.leaga({
      cheie: () => this.opt.cheie(),
      config: () => this.config,
      active: () => [...(this.primar()?.harta.values() ?? [])],
      platit: (secunde) => {
        this.secundePlatite += secunde;
      },
    });
    this.opt.onStare("conectare");
    const t = this.opt.timp();
    await this.conecteaza(t, t);
    this.ceas = setInterval(() => this.intretine(), 4000);
  }

  /** O altă configurație (limbile, traducerea): flux nou peste cel vechi, cu suprapunere. */
  async schimba(modificari: Record<string, unknown>): Promise<void> {
    this.config = { ...this.config, ...modificari };
    for (const k of Object.keys(modificari)) if (modificari[k] === undefined) delete this.config[k];
    const t = this.opt.timp();
    const vechi = this.primar();
    if (vechi) {
      vechi.acceptaPana = t + SUPRAPUNERE_MS;
      vechi.planificata = true;
    }
    await this.conecteaza(t, t + SUPRAPUNERE_MS);
  }

  /** O bucată de 100 ms de PCM 16 kHz mono, cu ora ei din ședință. */
  trimite(pcm: Int16Array, ms: number): void {
    if (this.oprit || this.inPauza) return;
    this.opt.recunoastere?.pcm(pcm, ms);
    this.inel.push({ ms, pcm });
    while (this.inel.length && this.inel[0].ms < ms - INEL_MS) this.inel.shift();
    this.secundePlatite += BUCATA_MS / 1000;
    if (this.traducere) this.secundeTraducere += BUCATA_MS / 1000;
    for (const c of this.cons) {
      if (c.terminata) continue;
      if (ms >= c.acceptaPana) {
        if (c.planificata && c.deschisa) this.termina(c);
        continue;
      }
      this.trimiteLa(c, pcm, ms);
    }
    const p = this.primar();
    if (p && ms - p.pornitLa > LIMITA_CONEXIUNE_MS && !this.cons.some((c) => c.acceptaDe > p.acceptaDe)) {
      void this.schimba({});
    }
  }

  /**
   * La pauză nu mai pleacă sunet. Soniox încheie întâi vorbirea rămasă provizorie (puțină liniște,
   * apoi „finalize”), ca fraza din clipa pauzei să vină întreagă, cu traducerea ei, acum și nu după
   * reluare. Se împlinește când vine „<fin>” sau după FINALIZARE_MS.
   */
  pauza(p: boolean): Promise<void> {
    if (!p) this.incheiePauza();
    else if (this.pauzaDe === null && !this.oprit) this.pauzaDe = this.acum();
    this.inPauza = p;
    this.laFin?.();
    // replica din clipa pauzei intră în banca de voci după ultimele ei cuvinte
    const inchideReplica = () => {
      if (this.inPauza) this.opt.recunoastere?.inchide();
    };
    const c = this.primar();
    if (!p || !c?.ws || !c.deschisa || c.ws.readyState !== WebSocket.OPEN) {
      if (p) inchideReplica();
      return Promise.resolve();
    }
    const ms = this.opt.timp();
    for (let i = 0; i < LINISTE_FINALIZARE; i++) this.trimiteLa(c, new Int16Array(BUCATA_MS * 16), ms + i * BUCATA_MS);
    c.ws.send(JSON.stringify({ type: "finalize" }));
    return new Promise<void>((ok) => {
      const gata = () => {
        clearTimeout(ceas);
        if (this.laFin === gata) this.laFin = null;
        ok();
      };
      const ceas = setTimeout(gata, FINALIZARE_MS);
      this.laFin = gata;
    }).then(inchideReplica);
  }

  async opreste(): Promise<void> {
    // recunoașterea în curs se oprește și se plătește acum: după oprire, fluxul își lasă secundele
    this.opt.recunoastere?.opreste();
    this.incheiePauza();
    this.oprit = true;
    this.laFin?.();
    if (this.ceas) clearInterval(this.ceas);
    this.ceas = null;
    this.principalaLaOprire = this.primar() ?? null;
    await Promise.all(
      this.cons
        .filter((c) => !c.terminata)
        .map(
          (c) =>
            new Promise<void>((ok) => {
              this.termina(c);
              const t = setTimeout(() => {
                c.ws?.close();
                ok();
              }, 5000);
              c.ws?.addEventListener("close", () => {
                clearTimeout(t);
                ok();
              });
              if (!c.ws || c.ws.readyState === WebSocket.CLOSED) {
                clearTimeout(t);
                ok();
              }
            })
        )
    );
    this.cons = [];
    this.principalaLaOprire = null;
    // ultimele cuvinte, venite după oprire, își pun replica în bancă
    this.opt.recunoastere?.inchide();
    this.opt.onStare("oprit");
  }

  // ── intern ──────────────────────────────────────────────────────────────

  private acum(): number {
    return this.opt.acum ? this.opt.acum() : performance.now();
  }

  /** Pauza în curs trece în secundele plătite (la reluare sau la oprire). */
  private incheiePauza() {
    if (this.pauzaDe === null) return;
    this.secundePlatite += (this.acum() - this.pauzaDe) / 1000;
    this.pauzaDe = null;
  }

  private primar(): Conexiune | undefined {
    return [...this.cons].reverse().find((c) => !c.terminata && c.acceptaPana === Infinity);
  }

  private trimiteLa(c: Conexiune, pcm: Int16Array, ms: number) {
    if (!c.deschisa || !c.ws || c.ws.readyState !== WebSocket.OPEN) {
      c.coada.push({ ms, pcm });
      return;
    }
    if (Math.abs(ms - c.asteptatMs) > 150) c.ancore.push([c.trimisMs, ms]);
    c.ws.send(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    c.trimisMs += BUCATA_MS;
    c.asteptatMs = ms + BUCATA_MS;
  }

  private termina(c: Conexiune) {
    if (c.terminata) return;
    c.terminata = true;
    try {
      if (c.ws && c.ws.readyState === WebSocket.OPEN) c.ws.send("");
    } catch {
      // deja închis
    }
  }

  private intretine() {
    for (const c of this.cons) {
      if (!c.terminata && c.deschisa && c.ws?.readyState === WebSocket.OPEN && this.inPauza) {
        c.ws.send(JSON.stringify({ type: "keepalive" }));
      }
    }
    this.cons = this.cons.filter((c) => !(c.terminata && (!c.ws || c.ws.readyState === WebSocket.CLOSED)));
  }

  /** Ora din ședință a unui moment din fluxul unei conexiuni. */
  private oraSesiune(c: Conexiune, streamMs: number): number {
    let ancora = c.ancore[0];
    for (const a of c.ancore) if (a[0] <= streamMs) ancora = a;
    return ancora ? ancora[1] + (streamMs - ancora[0]) : streamMs;
  }

  /** La o reconectare (`recuperare`), o cheie care nu vine (fără rețea) nu e o eroare: fluxul rămâne
   *  „reconectare” și se reîncearcă. */
  private async conecteaza(reluareDe: number, acceptaDe: number, recuperare = false): Promise<void> {
    let cheie: CheieSoniox;
    try {
      cheie = await this.opt.cheie();
    } catch (e) {
      if (!recuperare) this.opt.onStare("eroare", e instanceof Error ? e.message : "Cheia de transcriere nu a putut fi obținută.");
      throw e;
    }
    this.model = cheie.model;
    this.url = cheie.ws_url;
    const c: Conexiune = {
      id: this.nextId++,
      ws: null,
      deschisa: false,
      trimisMs: 0,
      asteptatMs: -1,
      ancore: [],
      harta: new Map(),
      voturi: new Map(),
      acceptaDe,
      acceptaPana: Infinity,
      pornitLa: this.opt.timp(),
      planificata: false,
      terminata: false,
      coada: this.inel.filter((x) => x.ms >= reluareDe - 50),
    };
    this.cons.push(c);
    this.deschide(c, cheie.api_key, true);
  }

  private deschide(c: Conexiune, cheie: string, cuSubprotocol: boolean) {
    const ws = cuSubprotocol ? new WebSocket(this.url, ["soniox-api-key", cheie]) : new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    c.ws = ws;
    let deschis = false;
    ws.onopen = () => {
      deschis = true;
      const cfg: Record<string, unknown> = {
        model: this.model,
        audio_format: "pcm_s16le",
        sample_rate: 16000,
        num_channels: 1,
        // detecția sfârșitului de frază vine din setările ședinței (implicit oprită: Soniox
        // spune că scade precizia separării vorbitorilor)
        ...this.config,
      };
      if (!cuSubprotocol) cfg.api_key = cheie;
      ws.send(JSON.stringify(cfg));
      c.deschisa = true;
      this.incercari = 0;
      const coada = c.coada;
      c.coada = [];
      for (const x of coada) this.trimiteLa(c, x.pcm, x.ms);
      this.opt.onStare("live");
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      let m: MesajRT;
      try {
        m = JSON.parse(e.data) as MesajRT;
      } catch {
        return;
      }
      if (m.error_code) {
        this.eroare(c, m);
        return;
      }
      if (m.tokens?.length) this.tokeni(c, m.tokens);
      if (m.finished) {
        c.terminata = true;
        ws.close();
      }
    };
    ws.onerror = () => {
      if (!deschis && cuSubprotocol) {
        // unele rețele/proxy-uri nu lasă subprotocolul; a doua încercare trimite cheia în configurație
        c.ws = null;
        this.deschide(c, cheie, false);
      }
    };
    ws.onclose = () => {
      c.deschisa = false;
      if (!deschis && cuSubprotocol && c.ws !== ws) return; // a preluat a doua încercare
      if (this.oprit || c.terminata || c.planificata) {
        c.terminata = true;
        return;
      }
      c.terminata = true;
      this.recupereaza();
    };
  }

  /** Fără rețea (sau cu Soniox căzut) nu se renunță: se reîncearcă până revine conexiunea, la cel
   *  mult 10 s, cât fluxul nu e oprit. Înregistrarea merge între timp, iar transcrierea finală o
   *  acoperă și pe porțiunea fără transcriere live. */
  private recupereaza() {
    if (this.oprit || this.primar()) return;
    this.incercari += 1;
    this.opt.onStare("reconectare");
    const de = Math.max(0, this.ultimFinalMs - 5000);
    const asteapta = Math.min(10_000, 500 * 2 ** Math.min(this.incercari - 1, 5));
    setTimeout(() => {
      if (!this.oprit && !this.primar()) void this.conecteaza(de, this.ultimFinalMs, true).catch(() => this.recupereaza());
    }, asteapta);
  }

  private eroare(c: Conexiune, m: MesajRT) {
    const cod = m.error_code ?? 0;
    c.terminata = true;
    c.ws?.close();
    if (cod === 402) {
      this.opt.onStare("eroare", "Creditul Soniox s-a terminat: transcrierea s-a oprit. Adaugă fonduri în console.soniox.com.");
      return;
    }
    if (cod === 400) {
      this.opt.onStare("eroare", `Soniox a refuzat configurația: ${m.error_message ?? ""}`);
      return;
    }
    // 408, 413 (limita de durată), 429, 5xx, cheie expirată: flux nou
    this.recupereaza();
  }

  private tokeni(c: Conexiune, tokeni: TokenRT[]) {
    const esteprimar = c === this.primar() || (c.acceptaPana !== Infinity && !this.primarDeschis());
    const provizorii: TokenRT[] = [];
    // Traducerea vine „bucată cu bucată, în aceeași ordine” cu vorbirea: o bucată = tokenii de
    // traducere consecutivi din mesaj, cu aceeași limbă sursă. O trimitem întreagă, la locul ei
    // în șir, ca să ajungă la fraza pe care o traduce, nu la una începută după ea.
    let bucata = "";
    let limbaBucatii = "";
    // traduce o singură conexiune (cât se suprapun două, doar cea nouă), iar la oprire tot ea, până
    // la ultimul mesaj
    const traduce = c === this.primar() || c === this.principalaLaOprire;
    const trimiteBucata = () => {
      if (bucata && traduce) this.opt.onTraducere(bucata, limbaBucatii);
      bucata = "";
    };
    for (const t of tokeni) {
      if (t.translation_status === "translation") {
        // documentația nu garantează câmpul is_final pe traduceri: lipsa lui înseamnă final
        if (t.is_final === false) continue;
        const sursa = t.source_language ?? "";
        if (bucata && sursa !== limbaBucatii) trimiteBucata();
        limbaBucatii = sursa;
        bucata += t.text;
        continue;
      }
      trimiteBucata();
      if (t.text.trim() === "<fin>") {
        // „finalize” s-a încheiat: tot ce era provizoriu a venit deja, final, în acest șir
        if (c === this.primar()) this.laFin?.();
        continue;
      }
      if (!t.is_final) {
        provizorii.push(t);
        continue;
      }
      if (t.start_ms === undefined) continue;
      const start = this.oraSesiune(c, t.start_ms);
      const end = this.oraSesiune(c, t.end_ms ?? t.start_ms);
      const eticheta = t.speaker ?? "1";
      if (start < c.acceptaDe) {
        this.voteaza(c, eticheta, start, end);
        continue;
      }
      if (start >= c.acceptaPana) continue;
      const tok: TokenSesiune = {
        text: t.text,
        start,
        end,
        conf: t.confidence ?? 1,
        v: this.cod(c, eticheta),
        limba: t.language ?? "",
      };
      if (tok.text.trim() && tok.text.trim() !== "<end>" && tok.text.trim() !== "<fin>") {
        this.istoric.push(tok);
        while (this.istoric.length && this.istoric[0].end < end - 20_000) this.istoric.shift();
        this.ultimFinalMs = Math.max(this.ultimFinalMs, end);
        this.opt.recunoastere?.token(tok.v, start, end);
      }
      this.opt.onToken(tok);
    }
    trimiteBucata();
    if (esteprimar) {
      const text = provizorii.map((t) => t.text).join("");
      const eticheta = provizorii[0]?.speaker;
      this.opt.onProvizoriu(text, eticheta ? c.harta.get(eticheta) ?? "" : "");
    }
  }

  private primarDeschis(): boolean {
    const p = this.primar();
    return !!p && p.deschisa;
  }

  private voteaza(c: Conexiune, eticheta: string, start: number, end: number) {
    let voturi = c.voturi.get(eticheta);
    if (!voturi) {
      voturi = new Map();
      c.voturi.set(eticheta, voturi);
    }
    for (const h of this.istoric) {
      const comun = Math.min(h.end, end) - Math.max(h.start, start);
      if (comun > 0) voturi.set(h.v, (voturi.get(h.v) ?? 0) + comun);
    }
  }

  private cod(c: Conexiune, eticheta: string): string {
    const existent = c.harta.get(eticheta);
    if (existent) return existent;
    let ales = "";
    const voturi = c.voturi.get(eticheta);
    if (voturi && voturi.size) {
      const folosite = new Set(c.harta.values());
      let max = 0;
      voturi.forEach((ms, cod) => {
        if (ms > max && !folosite.has(cod)) {
          max = ms;
          ales = cod;
        }
      });
    }
    if (!ales) {
      // prima conexiune: etichetele motorului devin coduri în ordinea apariției
      ales = this.opt.codNou();
      this.opt.recunoastere?.codNou(ales);
    }
    c.harta.set(eticheta, ales);
    return ales;
  }
}
