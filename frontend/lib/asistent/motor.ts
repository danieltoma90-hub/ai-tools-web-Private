// Motorul ședinței live: captura sunetului, fluxul Soniox al gazdei, firele invitaților, asamblorul
// frazelor, înregistrarea pe bucăți și ceasul ședinței.
//
// Pagina spune doar ce vrea — „live”, „pauză” sau „oprit” — iar o singură buclă duce motorul acolo,
// pas cu pas. După fiecare așteptare (sunetul, cheia Soniox, fluxul, încheierea frazei) bucla se
// uită din nou la ce se vrea acum. Așa, un clic dat cât încă pornește sau se oprește ceva (Pauză,
// Oprește, un al doilea Reia) nu mai poate lăsa în urmă un flux deschis, o înregistrare dublă sau
// sunet trimis în pauză: pasul în curs se termină, iar următorul pornește din starea nouă.
//
// Clasa nu atinge browserul direct: captura, fluxul, firele și asamblorul vin din `fabrici`, ca
// testele (teste/motor.test.ts) să ruleze în Node, cu piese simulate.
import type { RezultatCaptare } from "./audio";
import type { FluxInvitati } from "./invitati";
import type { LegaturaFlux } from "./recunoastere";
import type { TokenSesiune } from "./segmente";
import type { CheieSoniox, StareFlux } from "./soniox";
import type { Invitat, Segment } from "./tipuri";

export type StareMotor = "oprit" | "pornire" | "live" | "pauza" | "oprire";
export type Dorit = "oprit" | "live" | "pauza";

/** Bucățile înregistrării: câte 30 s, urcate pe rând în Storage. */
const BUCATA_MS = 30_000;
const PCM_MS = 100;
/** 2 ore de Opus la ~32 kbit/s ≈ 29 MB: sub 50 MB pe fișier și sub 300 de minute la Soniox. */
export const ROTIRE_MS = 2 * 60 * 60 * 1000;
/** De câte ori se încearcă o bucată refuzată de server; o cădere de rețea se reîncearcă până trece. */
const INCERCARI_INCARCARE = 4;
/** Cel mai lung răgaz între două încercări: când revine conexiunea, bucățile urcă în cel mult atât. */
const RAGAZ_INCARCARE_MAX_MS = 10_000;

/** Serverul a refuzat cererea (4xx, în afară de 408 și 429): reîncercarea n-o mai schimbă. O cădere de
 *  rețea (fără cod) sau un server căzut (5xx) trec când revine conexiunea. */
function refuzata(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export interface CapturaMotor {
  porneste(opt: { microfon: boolean; online: boolean }): Promise<RezultatCaptare>;
  pauza(p: boolean): void;
  readonly inregistreaza: boolean;
  pornesteInregistrarea(bucataMs: number, onBucata: (b: Blob) => void): void;
  opresteInregistrarea(): Promise<void>;
  opreste(): Promise<void>;
  onPcm: (pcm: Int16Array) => void;
  onNivel: (mic: number, online: number) => void;
  onSursaOprita: (sursa: "microfon" | "online") => void;
}

export interface FluxMotor {
  porneste(config: Record<string, unknown>): Promise<void>;
  trimite(pcm: Int16Array, ms: number): void;
  pauza(p: boolean): Promise<void>;
  schimba(modificari: Record<string, unknown>): Promise<void>;
  opreste(): Promise<void>;
  readonly secundeLive: number;
  readonly secundeTraducere: number;
}

export interface FireMotor {
  seteazaActiv(activ: boolean): void;
  limbaPrincipala(limba: string): void;
  limbaVorbita(hints: string[]): void;
  principalSegment(seg: Segment): void;
  principalTraducere(seg: Segment): void;
  principalDeschis(seg: Segment | null): void;
  principalProvizoriu(text: string): void;
  pcm(pcm: Int16Array, ms: number): void;
  pauza(p: boolean): void;
  opreste(): Promise<void>;
  secunde(): number;
}

export interface AsamblorMotor {
  token(t: TokenSesiune): void;
  traducere(text: string, limbaSursa: string): void;
  deschis(): Segment | null;
  inchide(): void;
  verificaLiniste(): void;
}

/** Aceleași opțiuni ca FluxTranscriere. */
export type OptiuniFlux = {
  cheie: () => Promise<CheieSoniox>;
  timp: () => number;
  codNou: () => string;
  onToken: (t: TokenSesiune) => void;
  onTraducere: (text: string, limbaSursa: string) => void;
  onProvizoriu: (text: string, cod: string) => void;
  onStare: (stare: StareFlux, mesaj?: string) => void;
  recunoastere?: LegaturaFlux;
};

/** Aceleași opțiuni ca FireInvitati. */
export type OptiuniFire = {
  sid: string;
  timp: () => number;
  hints: () => string[];
  cheie: (limba: string) => Promise<CheieSoniox>;
  bilet: () => Promise<string>;
  onInvitati: (lista: Invitat[]) => void;
  onFluxuri: (fluxuri: FluxInvitati[]) => void;
};

/** Aceleași funcții de răspuns ca Asamblor. */
export type ApeluriAsamblor = {
  segment: (s: Segment) => void;
  traducereActualizata: (s: Segment) => void;
  sursa: (start: number, end: number) => string;
  subiect: () => string;
  tinta: () => string;
};

export type Fabrici = {
  captura: () => CapturaMotor;
  flux: (opt: OptiuniFlux) => FluxMotor;
  fire: (opt: OptiuniFire) => FireMotor;
  asamblor: (ultimulN: number, cb: ApeluriAsamblor) => AsamblorMotor;
};

/** Ce află pagina de la motor. */
export type Anunturi = {
  stare: (stare: StareMotor, dorit: Dorit) => void;
  surse: (rez: RezultatCaptare) => void;
  segment: (seg: Segment, deschis: Segment | null) => void;
  traducere: (seg: Segment) => void;
  deschis: (seg: Segment | null) => void;
  provizoriu: (text: string, cod: string) => void;
  stareFlux: (stare: StareFlux, mesaj?: string) => void;
  nivel: (ms: number, mic: number, online: number) => void;
  sursaOprita: (sursa: "microfon" | "online") => void;
  invitati: (lista: Invitat[]) => void;
  fluxuriInvitati: (lista: FluxInvitati[]) => void;
  eveniment: (tip: "pauza" | "reluare") => void;
  /** O bucată din înregistrare a fost refuzată de server și după reîncercări (ora ei din ședință). */
  bucataPierduta: (ms: number) => void;
  /** Înregistrarea nu poate urca acum (fără rețea sau cu serverul căzut): `true` la prima bucată care
   *  așteaptă, `false` când a urcat; bucățile rămân pe disc și urcă singure când revine conexiunea. */
  incarcare: (blocata: boolean) => void;
  /** Câte bucăți rămase de la o pagină de dinainte a ședinței mai sunt de urcat (0 la sfârșit). */
  ramase: (n: number) => void;
  eroare: (mesaj: string) => void;
};

/** O bucată de înregistrare scrisă pe disc (bucatiIdb.ts) și încă neurcată. */
export type BucataPastrata = {
  r: number;
  parte: number;
  /** Începutul rulării, în ora ședinței. */
  start_ms: number;
  bucata: Blob;
  /** Fila care a înregistrat-o: rularea e a ei pe server. */
  fila: string;
};

/** Bucățile înregistrării se scriu pe disc înainte să urce și se șterg de acolo după: o pagină închisă,
 *  reîncărcată fără internet sau un calculator oprit brusc nu le mai pierd (vezi urcaRamase). */
export type DepozitBucati = {
  pastreaza: (b: Omit<BucataPastrata, "fila">) => Promise<void>;
  uita: (r: number, parte: number) => Promise<void>;
};

export type DepsMotor = {
  sid: string;
  surse: { microfon: boolean; online: boolean };
  limbi: readonly string[];
  fabrici: Fabrici;
  cheie: (limba?: string) => Promise<CheieSoniox>;
  bilet: () => Promise<string>;
  /** `fila`: doar pentru o bucată rămasă de la altă pagină, fila care a înregistrat-o. */
  incarcaBucata: (r: number, parte: number, bucata: Blob, startMs: number, fila?: string) => Promise<void>;
  bucati?: DepozitBucati;
  /** Din pagină: capătul ultimei fraze, ultimul număr de frază, un cod nou de vorbitor etc. */
  capatSegmente: () => number;
  ultimulN: () => number;
  codNou: () => string;
  /** Recunoașterea vorbitorilor după voce: trăiește cât pagina, peste fluxurile pornite de motor. */
  recunoastere?: LegaturaFlux;
  subiect: () => string;
  sursa: (start: number, end: number) => string;
  la: Anunturi;
  acum?: () => number;
  programeaza?: (fn: () => void, ms: number) => () => void;
  asteapta?: (ms: number) => Promise<void>;
};

export type InitMotor = {
  /** Durata ședinței de până acum (după o reîncărcare sau o ciornă). */
  baza: number;
  rulari: { r: number; start_ms: number }[];
  /** Secundele Soniox ale fluxurilor deja închise. */
  soniox: { live: number; traducere: number; invitati: number };
  limba: string;
  tinta: string;
  link: boolean;
};

type Cerere = { captura?: CapturaMotor; inainte?: () => Promise<void>; mesajEroare: string };

export class MotorSedinta {
  private _stare: StareMotor = "oprit";
  private _dorit: Dorit = "oprit";
  private ruleaza = false;
  private asteptatori: (() => void)[] = [];
  private cerere: Cerere | null = null;

  private captura: CapturaMotor | null = null;
  private flux: FluxMotor | null = null;
  private fi: FireMotor | null = null;
  private asamblor: AsamblorMotor | null = null;
  private cheiePregatita: CheieSoniox | null = null;

  private t0 = 0;
  private baza: number;
  private _ceasAudio: number;
  /** Ora ședinței la apăsarea pe „oprește”: ceasul se oprește acolo, nu după închiderea fluxurilor. */
  private oraOpririi: number | null = null;
  /** Clipa (după `acum`) în care motorul a intrat în pauza în curs; null în afara pauzei. */
  private pauzaDe: number | null = null;

  private rotireCeruta = false;
  private anuleazaRotirea: (() => void) | null = null;
  readonly rulari: { r: number; start_ms: number }[];
  private rulare = { r: 0, parte: 0, start: 0, bucati: [] as Blob[] };
  private upload: Promise<void> = Promise.resolve();
  /** Bucățile rămase pe disc deja puse la urcat (`r|parte`): o citire nouă a discului nu le mai pune o dată. */
  private readonly ramaseLuate = new Set<string>();
  private ramaseDeUrcat = 0;
  private soniox: { live: number; traducere: number; invitati: number };

  private limba: string;
  private tinta: string;
  private link: boolean;

  private readonly acum: () => number;
  private readonly programeaza: (fn: () => void, ms: number) => () => void;
  private readonly asteapta: (ms: number) => Promise<void>;

  constructor(
    private readonly d: DepsMotor,
    init: InitMotor
  ) {
    this.baza = init.baza;
    this._ceasAudio = init.baza;
    this.rulari = [...init.rulari];
    this.soniox = { ...init.soniox };
    this.limba = init.limba;
    this.tinta = init.tinta;
    this.link = init.link;
    this.acum = d.acum ?? (() => performance.now());
    this.programeaza =
      d.programeaza ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      });
    this.asteapta = d.asteapta ?? ((ms) => new Promise((ok) => setTimeout(ok, ms)));
  }

  // ── ce vede pagina ─────────────────────────────────────────────────────

  get stare(): StareMotor {
    return this._stare;
  }

  get dorit(): Dorit {
    return this._dorit;
  }

  /** Ceasul ședinței (stă pe loc cât motorul e oprit). */
  timp(): number {
    return this.t0 ? this.baza + (this.acum() - this.t0) : this.baza;
  }

  /** Ce știe serverul când fila preia înregistrarea din altă filă: rularea nouă vine după rulările
   *  aceleia (altfel bucățile ei le-ar acoperi pe ale celeilalte), iar ceasul pornește de la durata de
   *  pe server, nu de unde o știa fila asta. */
  cunoasteSedinta(server: { rulari: { r: number; start_ms: number }[]; durata_ms: number }): void {
    for (const x of server.rulari) if (!this.rulari.some((y) => y.r === x.r)) this.rulari.push({ r: x.r, start_ms: x.start_ms });
    this.rulari.sort((a, b) => a.r - b.r);
    if (!this.t0) this.baza = Math.max(this.baza, server.durata_ms);
  }

  /** Cât ține pauza în curs, în ms (0 în afara ei). Fluxurile rămân deschise în pauză și se plătesc. */
  durataPauzei(): number {
    return this.pauzaDe === null ? 0 : this.acum() - this.pauzaDe;
  }

  /** Ceasul sunetului trimis: înaintează cu fiecare bucată de 100 ms. */
  get ceasAudio(): number {
    return this._ceasAudio;
  }

  deschis(): Segment | null {
    return this.asamblor?.deschis() ?? null;
  }

  /** Secundele Soniox de până acum: ale fluxurilor închise plus ale celor deschise. */
  secundeSoniox(): { live: number; traducere: number; invitati: number } {
    return {
      live: this.soniox.live + (this.flux?.secundeLive ?? 0),
      traducere: this.soniox.traducere + (this.flux?.secundeTraducere ?? 0),
      invitati: this.soniox.invitati + (this.fi?.secunde() ?? 0),
    };
  }

  /** Bucățile rulării curente, pentru redarea unui moment care nu a urcat încă. */
  bucatiLocale(nr: number): Blob[] | null {
    return this.rulare.r === nr ? this.rulare.bucati : null;
  }

  /** Se împlinește când au urcat (sau s-au abandonat) toate bucățile înregistrării de până acum. */
  asteaptaIncarcarea(): Promise<void> {
    return this.upload;
  }

  /**
   * Bucățile rămase pe disc de la o pagină de dinainte a ședinței (închisă cât încă urcau, reîncărcată
   * fără internet, un calculator oprit brusc): urcă în rândul celorlalte, în rularea filei care le-a
   * înregistrat, apoi pleacă de pe disc. Rulările lor se știu de acum, ca o rulare nouă din pagina asta
   * să vină după ele (altfel ar lua același număr și le-ar acoperi pe server). Discul se recitește la
   * reluare și la finalizare: o bucată găsită din nou nu mai urcă a doua oară.
   */
  urcaRamase(lista: BucataPastrata[]): Promise<void> {
    for (const b of lista) if (!this.rulari.some((y) => y.r === b.r)) this.rulari.push({ r: b.r, start_ms: b.start_ms });
    this.rulari.sort((a, b) => a.r - b.r);
    const noi = lista.filter((b) => !this.ramaseLuate.has(`${b.r}|${b.parte}`));
    if (!noi.length) return this.upload;
    this.ramaseDeUrcat += noi.length;
    this.d.la.ramase(this.ramaseDeUrcat);
    for (const b of noi) {
      this.ramaseLuate.add(`${b.r}|${b.parte}`);
      void this.pune({ r: b.r, parte: b.parte, start: b.start_ms, bucata: b.bucata, fila: b.fila }, Promise.resolve()).then(() =>
        this.d.la.ramase(--this.ramaseDeUrcat)
      );
    }
    return this.upload;
  }

  // ── comenzile paginii ──────────────────────────────────────────────────

  /**
   * Pornește sunetul: cu o captură deja pornită (prima pornire, după acord) sau cu una nouă (după o
   * reîncărcare ori dintr-o ciornă: se apelează din clic, browserul cere partajarea ecranului doar
   * atunci). `inainte` rulează după ce s-a dat sunetul și înaintea fluxurilor. Dacă motorul e deja
   * pornit sau pornește, nu se întâmplă nimic: un singur motor pe pagină.
   * Se împlinește cu `true` dacă s-a ajuns la „live” sau „pauză”.
   */
  porneste(opt: { captura?: CapturaMotor; inainte?: () => Promise<void>; mesajEroare?: string } = {}): Promise<boolean> {
    if (this._dorit === "oprit") {
      this.renuntaLaCerere();
      this.cerere = { captura: opt.captura, inainte: opt.inainte, mesajEroare: opt.mesajEroare ?? "Transcrierea nu a pornit" };
      this._dorit = "live";
      this.oraOpririi = null; // o oprire cerută și încă neajunsă nu mai are loc
      this.anunta();
    } else if (opt.captura && opt.captura !== this.captura && opt.captura !== this.cerere?.captura) {
      void opt.captura.opreste(); // o a doua captură nu mai are unde merge
    }
    return this.reconciliaza().then(() => this._stare === "live" || this._stare === "pauza");
  }

  pauza(p: boolean): void {
    if (this._dorit === "oprit") return;
    const d: Dorit = p ? "pauza" : "live";
    if (this._dorit === d) return;
    this._dorit = d;
    this.anunta();
    void this.reconciliaza();
  }

  /** Oprește tot; se împlinește când nu mai rulează nimic (nici o pornire începută între timp). */
  opreste(): Promise<void> {
    if (this.oraOpririi === null) this.oraOpririi = this.timp();
    this.renuntaLaCerere();
    if (this._dorit !== "oprit") {
      this._dorit = "oprit";
      this.anunta();
    }
    return this.reconciliaza();
  }

  schimbaLimba(limba: string): void {
    this.limba = limba;
    const hints = this.hints();
    void this.flux?.schimba({ language_hints: hints });
    this.fi?.limbaVorbita(hints);
  }

  schimbaTraducerea(tinta: string): void {
    this.tinta = tinta;
    void this.flux?.schimba({ translation: tinta ? { type: "one_way", target_language: tinta } : undefined });
    // invitații rămân pe limba lor: limba veche trece pe un flux separat, dacă o citește cineva
    this.fi?.limbaPrincipala(tinta);
  }

  /** Firele invitaților merg doar cât linkul lor e deschis. */
  seteazaLink(deschis: boolean): void {
    this.link = deschis;
    this.fi?.seteazaActiv(deschis);
  }

  /** La închiderea paginii: fraza deschisă se încheie pe loc, cu ce s-a auzit până acum, ca să plece
   *  odată cu ultimul lot (pasul în curs al buclei, dacă e unul, nu mai apucă să se termine). */
  inchideFraza(): void {
    this.asamblor?.inchide();
  }

  /** La fiecare secundă: fraza deschisă se închide după liniște. */
  verificaLiniste(): void {
    if (!this.asamblor) return;
    this.asamblor.verificaLiniste();
    this.anuntaDeschis();
  }

  // ── bucla ──────────────────────────────────────────────────────────────

  /** Se împlinește când bucla a ajuns unde se vrea (pornită acum sau deja în lucru). */
  private reconciliaza(): Promise<void> {
    const gata = new Promise<void>((ok) => this.asteptatori.push(ok));
    if (!this.ruleaza) void this.ruleazaBucla();
    return gata;
  }

  private async ruleazaBucla(): Promise<void> {
    // indicatorul se pune și se scoate în aceeași continuare cu alegerea pașilor: o cerere nouă nu
    // poate cădea între „nu mai e nimic de făcut” și ieșire, iar o buclă care n-are nimic de făcut
    // se încheie pe loc, fără să lase motorul marcat „în lucru”
    this.ruleaza = true;
    try {
      for (let pas = this.urmatorulPas(); pas; pas = this.urmatorulPas()) {
        try {
          await pas();
        } catch (e) {
          // pașii își prind singuri erorile; asta e doar plasa de siguranță
          this.d.la.eroare(e instanceof Error ? e.message : "Motorul ședinței s-a oprit");
          break;
        }
      }
    } finally {
      this.ruleaza = false;
      for (const ok of this.asteptatori.splice(0)) ok();
    }
  }

  private urmatorulPas(): (() => Promise<void>) | null {
    const s = this._stare;
    const d = this._dorit;
    if (s === "oprit" && d !== "oprit") return () => this.pornire();
    if ((s === "live" || s === "pauza") && d === "oprit") return () => this.oprireCompleta();
    if (s === "live" && d === "pauza") return () => this.intraInPauza();
    if (s === "pauza" && d === "live") return () => this.iesiDinPauza();
    if (s === "live" && d === "live" && this.rotireCeruta) return () => this.roteste();
    return null;
  }

  private async pornire(): Promise<void> {
    const cerere = this.cerere ?? { mesajEroare: "Transcrierea nu a pornit" };
    this.cerere = null;
    this.seteaza("pornire");
    try {
      // 1. sunetul: captura dată e pornită deja; una nouă se pornește acum (ținută întâi, ca o
      //    oprire cerută între timp s-o găsească)
      const captura = cerere.captura ?? this.d.fabrici.captura();
      this.captura = captura;
      if (!cerere.captura) this.d.la.surse(await captura.porneste(this.d.surse));
      if (this.renunt()) return await this.oprireCompleta();
      // 2. ce mai trebuie înaintea fluxurilor (continuarea: ședința înapoi pe live)
      if (cerere.inainte) {
        await cerere.inainte();
        if (this.renunt()) return await this.oprireCompleta();
      }
      // 3. ceasul pornește de unde a rămas
      this.t0 = this.acum();
      this.oraOpririi = null;
      this.baza = Math.max(this.baza, this.d.capatSegmente(), 0);
      this._ceasAudio = this.baza;
      // 4. asamblorul, cheia, fluxul gazdei și firele invitaților
      const asamblor = this.d.fabrici.asamblor(this.d.ultimulN(), {
        segment: (seg) => {
          const deschis = this.asamblor?.deschis() ?? null;
          this.d.la.segment(seg, deschis);
          this.fi?.principalSegment(seg);
          this.fi?.principalDeschis(deschis);
        },
        traducereActualizata: (seg) => {
          this.d.la.traducere(seg);
          this.fi?.principalTraducere(seg);
        },
        sursa: (a, b) => this.d.sursa(a, b),
        subiect: () => this.d.subiect(),
        tinta: () => this.tinta,
      });
      this.asamblor = asamblor;
      const cheie = await this.d.cheie();
      if (this.renunt()) return await this.oprireCompleta();
      this.cheiePregatita = cheie;
      const flux = this.d.fabrici.flux({
        cheie: async () => {
          const k = this.cheiePregatita ?? (await this.d.cheie());
          this.cheiePregatita = null;
          return k;
        },
        timp: () => this._ceasAudio,
        codNou: () => this.d.codNou(),
        onToken: (t) => {
          asamblor.token(t);
          this.anuntaDeschis();
        },
        onTraducere: (text, limbaSursa) => {
          asamblor.traducere(text, limbaSursa);
          this.anuntaDeschis();
        },
        onProvizoriu: (text, cod) => {
          this.d.la.provizoriu(text, cod);
          this.fi?.principalProvizoriu(text);
        },
        onStare: (stare, mesaj) => this.d.la.stareFlux(stare, mesaj),
        recunoastere: this.d.recunoastere,
      });
      this.flux = flux;
      const fi = this.d.fabrici.fire({
        sid: this.d.sid,
        timp: () => this._ceasAudio,
        hints: () => this.hints(),
        cheie: (l) => this.d.cheie(l),
        bilet: () => this.d.bilet(),
        onInvitati: (lista) => this.d.la.invitati(lista),
        onFluxuri: (lista) => this.d.la.fluxuriInvitati(lista),
      });
      fi.limbaPrincipala(this.tinta);
      fi.seteazaActiv(this.link);
      this.fi = fi;
      this.legaCaptura(captura);
      await flux.porneste({ ...cheie.config, language_hints: this.hints() });
      if (this.renunt()) return await this.oprireCompleta();
      // 5. înregistrarea pornește doar dacă tot „live” se vrea; „pauză” e pasul următor al buclei
      if (this._dorit === "live") this.pornesteRulare();
      this.seteaza("live");
    } catch (e) {
      await this.inchideTot();
      this._dorit = "oprit";
      this.seteaza("oprit");
      this.d.la.eroare(e instanceof Error && e.message ? e.message : cerere.mesajEroare);
    }
  }

  private renunt(): boolean {
    return this._dorit === "oprit";
  }

  private async oprireCompleta(): Promise<void> {
    this.seteaza("oprire");
    await this.inchideTot();
    this.seteaza("oprit");
  }

  /** Oprește tot ce e pornit; ceasul stă pe loc la ora apăsării. */
  private async inchideTot(): Promise<void> {
    if (this.t0) this.baza = Math.round(this.oraOpririi ?? this.timp());
    this.t0 = 0;
    this.oraOpririi = null;
    this.anuleazaRotirea?.();
    this.anuleazaRotirea = null;
    this.rotireCeruta = false;
    const { flux, fi, captura } = this;
    const oricum = () => {};
    // fraza deschisă se închide abia după flux: la oprire, Soniox trimite ultimele cuvinte ale
    // vorbirii primite și traducerea lor, care altfel ar ajunge pe un rând separat
    await flux?.opreste().catch(oricum);
    await fi?.opreste().catch(oricum);
    this.asamblor?.inchide();
    await captura?.opreste().catch(oricum);
    // fluxurile oprite își lasă secundele în bază: cele pornite după ele numără mai departe
    this.soniox.live += flux?.secundeLive ?? 0;
    this.soniox.traducere += flux?.secundeTraducere ?? 0;
    this.soniox.invitati += fi?.secunde() ?? 0;
    this.flux = null;
    this.fi = null;
    this.captura = null;
    this.asamblor = null;
    this.cheiePregatita = null;
    this._ceasAudio = this.baza;
  }

  private async intraInPauza(): Promise<void> {
    const captura = this.captura;
    this.anuleazaRotirea?.();
    this.anuleazaRotirea = null;
    this.rotireCeruta = false;
    // de aici nu mai pleacă sunet și nu se mai înregistrează nimic; Soniox încheie întâi vorbirea
    // deja primită, ca fraza din clipa pauzei să se închidă întreagă, cu traducerea ei
    captura?.pauza(true);
    const inregistrareOprita = captura?.opresteInregistrarea();
    this.fi?.pauza(true);
    this.seteaza("pauza");
    await this.flux?.pauza(true);
    this.asamblor?.inchide();
    await inregistrareOprita;
    this.d.la.eveniment("pauza");
  }

  private async iesiDinPauza(): Promise<void> {
    this._ceasAudio = this.timp();
    void this.flux?.pauza(false);
    this.fi?.pauza(false);
    this.captura?.pauza(false);
    this.pornesteRulare();
    this.seteaza("live");
    this.d.la.eveniment("reluare");
  }

  /** O ședință lungă se înregistrează în rulări de cel mult 2 ore (vezi ROTIRE_MS). */
  private async roteste(): Promise<void> {
    this.rotireCeruta = false;
    const captura = this.captura;
    if (!captura) return;
    await captura.opresteInregistrarea();
    if (this._stare === "live" && this._dorit === "live" && this.captura === captura) this.pornesteRulare();
  }

  // ── piesele ─────────────────────────────────────────────────────────────

  private legaCaptura(captura: CapturaMotor): void {
    captura.onPcm = (pcm) => {
      // din clipa în care s-a cerut pauza sau oprirea nu mai pleacă sunet, chiar dacă pasul care
      // închide fraza încă rulează
      const flux = this.flux;
      if (this._dorit !== "live" || !flux) return;
      const ms = this._ceasAudio;
      this._ceasAudio += PCM_MS;
      flux.trimite(pcm, ms);
      this.fi?.pcm(pcm, ms);
    };
    captura.onNivel = (a, b) => this.d.la.nivel(this._ceasAudio, a, b);
    captura.onSursaOprita = (sursa) => this.d.la.sursaOprita(sursa);
  }

  private pornesteRulare(): void {
    const captura = this.captura;
    if (!captura || captura.inregistreaza) return;
    const nr = this.rulari.reduce((m, y) => Math.max(m, y.r), 0) + 1;
    const rulare = { r: nr, parte: 0, start: Math.round(this._ceasAudio), bucati: [] as Blob[] };
    this.rulare = rulare;
    this.rulari.push({ r: nr, start_ms: rulare.start });
    captura.pornesteInregistrarea(BUCATA_MS, (bucata) => {
      rulare.bucati.push(bucata);
      const parte = rulare.parte++;
      // pe disc întâi: dacă pagina se închide sau calculatorul se oprește înainte să urce, pagina
      // următoare a ședinței o găsește acolo (urcaRamase); fără disc, urcă oricum
      const pastrata = (this.d.bucati?.pastreaza({ r: rulare.r, parte, start_ms: rulare.start, bucata }) ?? Promise.resolve()).catch(() => {});
      void this.pune({ r: rulare.r, parte, start: rulare.start, bucata }, pastrata);
    });
    // o rulare nouă își are propriul ceas de 2 ore: o rotire cerută înainte (de exemplu în pauză) nu
    // mai are rost
    this.rotireCeruta = false;
    this.anuleazaRotirea?.();
    this.anuleazaRotirea = this.programeaza(() => {
      this.rotireCeruta = true;
      void this.reconciliaza();
    }, ROTIRE_MS);
  }

  /**
   * O bucată la rând de urcat, după celelalte. Fără rețea (sau cu serverul căzut) se reîncearcă până
   * urcă, iar bucățile de după așteaptă după ea, în ordine; doar o bucată refuzată de server se
   * abandonează, ca oprirea să nu aștepte la nesfârșit. Urcată sau refuzată de tot, pleacă de pe disc,
   * după ce scrierea ei (`pastrata`) s-a terminat; rândul nu așteaptă discul.
   */
  private pune(b: { r: number; parte: number; start: number; bucata: Blob; fila?: string }, pastrata: Promise<void>): Promise<void> {
    this.upload = this.upload.then(async () => {
      let refuzuri = 0;
      let blocata = false;
      for (let incercare = 0; ; incercare++) {
        try {
          await this.d.incarcaBucata(b.r, b.parte, b.bucata, b.start, b.fila);
          if (blocata) this.d.la.incarcare(false);
          break;
        } catch (e) {
          if (refuzata(e)) {
            if (++refuzuri >= INCERCARI_INCARCARE) {
              if (blocata) this.d.la.incarcare(false);
              this.d.la.bucataPierduta(b.start + b.parte * BUCATA_MS);
              break;
            }
          } else if (!blocata) {
            blocata = true;
            this.d.la.incarcare(true);
          }
          await this.asteapta(Math.min(RAGAZ_INCARCARE_MAX_MS, 2000 * (incercare + 1)));
        }
      }
      // o scriere care nu se mai termină (în unele browsere IndexedDB rămâne agățat) nu ține pe loc
      // bucățile de după și nici oprirea
      void pastrata.then(() => this.d.bucati?.uita(b.r, b.parte)).catch(() => {});
    });
    return this.upload;
  }

  private hints(): string[] {
    return [this.limba, ...this.d.limbi.filter((l) => l !== this.limba)];
  }

  private anuntaDeschis(): void {
    const d = this.asamblor?.deschis() ?? null;
    this.d.la.deschis(d);
    this.fi?.principalDeschis(d);
  }

  /** O pornire cerută și neîncepută nu mai are rost: captura dată pentru ea se oprește. */
  private renuntaLaCerere(): void {
    const c = this.cerere;
    this.cerere = null;
    if (c?.captura) void c.captura.opreste();
  }

  private seteaza(stare: StareMotor): void {
    if (stare !== "pauza") this.pauzaDe = null;
    else if (this._stare !== "pauza") this.pauzaDe = this.acum();
    this._stare = stare;
    this.anunta();
  }

  private anunta(): void {
    this.d.la.stare(this._stare, this._dorit);
  }
}
