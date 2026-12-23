// Firele invitaților, ținute de laptopul gazdei.
//
// Fiecare invitat conectat citește într-o limbă. Soniox traduce un flux într-o singură limbă, așa că:
//  - limba în care traduce gazda se ia din fluxul ei: aceleași fraze pe care le vede și ea;
//  - fiecare altă limbă primește un flux propriu, pe același sunet (o cheie Soniox pe flux);
//  - un flux de care nu mai are nevoie nimeni un minut se închide. Contează limbile, nu oamenii.
// Ce alege gazda nu schimbă limba invitaților și invers: când gazda își schimbă traducerea, limba
// veche trece pe un flux propriu, iar cea nouă se ia de acum din fluxul gazdei.
// Frazele pleacă la server direct (vezi fir.ts), doar cât linkul invitaților e deschis: cât sunt invitați
// conectați, orice schimbare pleacă la primul pas liber (trimitereInvitati.ts), iar citirea lor, care
// așteaptă pe server, o primește imediat; altfel pleacă doar semnul de viață.
import { EroareFir, fir } from "./fir";
import { Asamblor } from "./segmente";
import { FluxTranscriere, type CheieSoniox, type StareFlux } from "./soniox";
import type { DeschisFir, Invitat, LinieFir, RaspunsFirGazda, Segment } from "./tipuri";
import { acelasiDeschis, deTrimis } from "./trimitereInvitati";

const PAS_MS = 100;
const INCHIDE_NEFOLOSIT_MS = 60_000;
const REINCEARCA_MS = 15_000;
const MAX_LOT = 200;
const PASTREAZA_LINII = 100;
const LIMBI_FIR = ["tr", "en", "ro"];

type Propriu = {
  id: number;
  flux: FluxTranscriere;
  asamblor: Asamblor;
  provizoriu: string;
  stare: StareFlux;
  eroareLa: number;
};

type Linie = LinieFir & { rev: number };

type FirLimba = {
  limba: string;
  /** De unde vin frazele acum: fluxul gazdei, un flux propriu sau (deocamdată) de nicăieri. */
  sursa: "principal" | "propriu" | "";
  propriu: Propriu | null;
  k: number;
  harta: Map<string, number>;
  linii: Map<number, Linie>;
  murdare: Set<number>;
  deschis: DeschisFir | null;
  nefolositDin: number | null;
  reincearcaDupa: number;
};

export type FluxInvitati = { limba: string; sursa: "principal" | "propriu"; stare: string };

function deschisDin(seg: Segment | null, provizoriu: string): DeschisFir | null {
  const text = [seg?.text ?? "", provizoriu].filter(Boolean).join(" ").trim();
  if (!text && !seg?.trad) return null;
  return { text, trad: seg?.trad ?? "", limba: seg?.limba ?? "" };
}

export class FireInvitati {
  private fire = new Map<string, FirLimba>();
  private principal = "";
  private segPrincipal: Segment | null = null;
  private provPrincipal = "";
  private cerute: string[] = [];
  private maxK: Record<string, number> = {};
  private bilet = "";
  private ceas: ReturnType<typeof setInterval> | null = null;
  private ultimaTrimitere = 0;
  /** S-a schimbat ceva de la lotul dinainte (o frază, fraza deschisă, ce limbi se trimit). */
  private schimbat = false;
  private conectati = 0;
  private esecLa = 0;
  private inZbor = false;
  private activ = false;
  private oprit = false;
  private inPauza = false;
  private nextId = 1;
  private secundeTrecute = 0;

  constructor(
    private readonly opt: {
      sid: string;
      timp: () => number;
      /** Limbile vorbite, în ordinea gazdei (prima = limba de acum). */
      hints: () => string[];
      cheie: (limba: string) => Promise<CheieSoniox>;
      bilet: () => Promise<string>;
      onInvitati: (lista: Invitat[]) => void;
      onFluxuri: (fluxuri: FluxInvitati[]) => void;
    }
  ) {}

  // ── comenzile paginii ─────────────────────────────────────────────────

  /** Trimiterea are rost doar cât linkul invitaților e deschis. Fără el, fluxurile proprii se închid. */
  seteazaActiv(activ: boolean): void {
    if (this.oprit || activ === this.activ) return;
    this.activ = activ;
    if (activ) {
      this.ultimaTrimitere = 0;
      this.ceas = setInterval(() => this.pas(), PAS_MS);
      return;
    }
    if (this.ceas) clearInterval(this.ceas);
    this.ceas = null;
    this.cerute = [];
    for (const f of this.fire.values()) {
      void this.inchidePropriu(f);
      f.sursa = "";
      f.deschis = null;
    }
    this.anuntaFluxuri();
  }

  /** Limba în care traduce acum gazda; invitații din limba aceea citesc din fluxul ei. */
  limbaPrincipala(limba: string): void {
    const vechi = this.principal;
    this.principal = limba;
    if (vechi === limba) return;
    const fv = this.fire.get(vechi);
    if (fv && fv.sursa === "principal") {
      fv.sursa = "";
      this.seteazaDeschis(fv, null);
      if (this.cerute.includes(vechi)) void this.deschidePropriu(fv);
    }
    const fn = this.fire.get(limba);
    if (fn && fn.sursa === "propriu") {
      void this.inchidePropriu(fn);
      fn.sursa = "principal";
    } else if (fn && !fn.sursa && this.cerute.includes(limba)) {
      fn.sursa = "principal";
    }
    this.schimbat = true;
    this.anuntaFluxuri();
  }

  /** Gazda a schimbat limba vorbită: fluxurile proprii primesc aceleași indicii de limbă. */
  limbaVorbita(hints: string[]): void {
    for (const f of this.fire.values()) if (f.propriu) void f.propriu.flux.schimba({ language_hints: hints });
  }

  principalSegment(seg: Segment): void {
    for (const f of this.fire.values()) if (f.sursa === "principal") this.linieNoua(f, `p:${seg.n}`, seg);
  }

  principalTraducere(seg: Segment): void {
    for (const f of this.fire.values()) if (f.sursa === "principal") this.linieSchimbata(f, `p:${seg.n}`, seg);
  }

  principalDeschis(seg: Segment | null): void {
    this.segPrincipal = seg;
    this.deschisPrincipal();
  }

  principalProvizoriu(text: string): void {
    this.provPrincipal = text;
    this.deschisPrincipal();
  }

  /** O bucată de 100 ms de sunet: merge și la fluxurile proprii. */
  pcm(pcm: Int16Array, ms: number): void {
    for (const f of this.fire.values()) f.propriu?.flux.trimite(pcm, ms);
  }

  pauza(p: boolean): void {
    this.inPauza = p;
    for (const f of this.fire.values()) {
      const prop = f.propriu;
      if (!prop) continue;
      // ca la gazdă: fraza se închide după ce Soniox a încheiat vorbirea rămasă
      void prop.flux.pauza(p).then(() => {
        if (p && this.inPauza && f.propriu === prop) prop.asamblor.inchide();
      });
    }
    this.ultimaTrimitere = 0; // invitații află imediat
  }

  async opreste(): Promise<void> {
    this.oprit = true;
    if (this.ceas) clearInterval(this.ceas);
    this.ceas = null;
    await Promise.all([...this.fire.values()].map((f) => this.inchidePropriu(f)));
  }

  /** Secundele de sunet trimise fluxurilor proprii (fiecare cu traducere), pentru cost. */
  secunde(): number {
    let s = this.secundeTrecute;
    for (const f of this.fire.values()) if (f.propriu) s += f.propriu.flux.secundeLive;
    return s;
  }

  // ── intern ────────────────────────────────────────────────────────────

  private pas(): void {
    const acum = Date.now();
    for (const f of this.fire.values()) {
      const p = f.propriu;
      if (p) {
        p.asamblor.verificaLiniste();
        this.deschisPropriu(f, p);
        // un flux căzut (rețea, cheie) se redeschide după o pauză, la următorul răspuns
        if (p.stare === "eroare" && acum - p.eroareLa > REINCEARCA_MS) {
          void this.inchidePropriu(f);
          f.sursa = "";
        }
      }
      if (f.nefolositDin !== null && acum - f.nefolositDin > INCHIDE_NEFOLOSIT_MS) {
        void this.inchidePropriu(f);
        f.sursa = "";
        f.deschis = null;
        f.nefolositDin = null;
        this.schimbat = true;
        this.anuntaFluxuri();
      }
    }
    const trimite = deTrimis({
      acum,
      ultima: this.ultimaTrimitere,
      inZbor: this.inZbor,
      cerute: this.cerute.length,
      schimbat: this.schimbat,
      conectati: this.conectati,
      esec: this.esecLa,
    });
    if (trimite) void this.trimite();
  }

  private async trimite(): Promise<void> {
    this.inZbor = true;
    this.ultimaTrimitere = Date.now();
    this.schimbat = false; // ce se schimbă cât lotul e în drum pleacă cu următorul
    const limbi: Record<string, { linii: LinieFir[]; deschis: DeschisFir | null }> = {};
    const trimise: [FirLimba, number, number][] = [];
    for (const f of this.fire.values()) {
      if (!f.sursa) continue;
      const linii: LinieFir[] = [];
      for (const k of f.murdare) {
        if (linii.length >= MAX_LOT) break;
        const l = f.linii.get(k);
        if (!l) {
          f.murdare.delete(k);
          continue;
        }
        linii.push({ k: l.k, text: l.text, trad: l.trad, limba: l.limba, ms: l.ms });
        trimise.push([f, k, l.rev]);
      }
      limbi[f.limba] = { linii, deschis: f.deschis };
    }
    try {
      if (!this.bilet) this.bilet = await this.opt.bilet();
      const r = await fir.trimite(this.opt.sid, this.bilet, { stare: this.inPauza ? "pauza" : "live", limbi });
      // ce s-a schimbat în timpul trimiterii pleacă data viitoare
      for (const [f, k, rev] of trimise) if (f.linii.get(k)?.rev === rev) f.murdare.delete(k);
      this.primit(r);
    } catch (e) {
      // serverul a repornit (alt bilet) sau nu răspunde: data viitoare, cu un bilet nou; frazele
      // netrimise rămân de trimis și pleacă cu semnul de viață
      if (e instanceof EroareFir && e.status === 401) this.bilet = "";
      this.esecLa = Date.now();
    } finally {
      this.inZbor = false;
    }
  }

  private primit(r: RaspunsFirGazda): void {
    this.maxK = r.max_k ?? {};
    this.conectati = r.invitati.filter((i) => i.conectat).length;
    this.opt.onInvitati(r.invitati);
    this.cerute = r.stare === "live" ? r.cerute.filter((l) => LIMBI_FIR.includes(l)) : [];
    if (this.oprit || !this.activ) return;
    const acum = Date.now();
    for (const limba of this.cerute) {
      let f = this.fire.get(limba);
      if (!f) {
        f = {
          limba,
          sursa: "",
          propriu: null,
          // după o reîncărcare a paginii, numerotarea continuă de unde a rămas pe server
          k: this.maxK[limba] ?? 0,
          harta: new Map(),
          linii: new Map(),
          murdare: new Set(),
          deschis: null,
          nefolositDin: null,
          reincearcaDupa: 0,
        };
        this.fire.set(limba, f);
      }
      f.nefolositDin = null;
      if (!f.sursa) {
        if (limba === this.principal) f.sursa = "principal";
        else if (acum >= f.reincearcaDupa) void this.deschidePropriu(f);
        this.schimbat = true;
      }
    }
    for (const f of this.fire.values()) {
      if (f.sursa && !this.cerute.includes(f.limba) && f.nefolositDin === null) f.nefolositDin = acum;
    }
    this.anuntaFluxuri();
  }

  private async deschidePropriu(f: FirLimba): Promise<void> {
    if (this.oprit || f.sursa === "propriu") return;
    f.sursa = "propriu";
    const id = this.nextId++;
    let n = 0;
    let prima: CheieSoniox | null = null;
    const asamblor = new Asamblor(0, {
      segment: (seg) => this.linieNoua(f, `d${id}:${seg.n}`, seg),
      traducereActualizata: (seg) => this.linieSchimbata(f, `d${id}:${seg.n}`, seg),
      sursa: () => "",
      subiect: () => "",
      tinta: () => f.limba,
    });
    const p: Propriu = { id, flux: null as unknown as FluxTranscriere, asamblor, provizoriu: "", stare: "conectare", eroareLa: 0 };
    p.flux = new FluxTranscriere({
      // o cheie Soniox pe conexiune: prima e luată mai jos, cele de la reconectări se cer acum
      cheie: async () => {
        const k = prima ?? (await this.opt.cheie(f.limba));
        prima = null;
        return k;
      },
      timp: this.opt.timp,
      codNou: () => `V${++n}`,
      onToken: (t) => {
        asamblor.token(t);
        this.deschisPropriu(f, p);
      },
      onTraducere: (text, limbaSursa) => {
        asamblor.traducere(text, limbaSursa);
        this.deschisPropriu(f, p);
      },
      onProvizoriu: (text) => {
        p.provizoriu = text;
        this.deschisPropriu(f, p);
      },
      onStare: (stare) => {
        p.stare = stare;
        if (stare === "eroare") p.eroareLa = Date.now();
        this.anuntaFluxuri();
      },
    });
    f.propriu = p;
    this.anuntaFluxuri();
    try {
      prima = await this.opt.cheie(f.limba);
      if (this.oprit || f.propriu !== p) return; // închis între timp
      await p.flux.porneste({ ...prima.config, language_hints: this.opt.hints() });
      if (this.inPauza) void p.flux.pauza(true);
    } catch {
      if (f.propriu === p) {
        f.propriu = null;
        f.sursa = "";
        f.reincearcaDupa = Date.now() + REINCEARCA_MS;
      }
      this.anuntaFluxuri();
    }
  }

  private async inchidePropriu(f: FirLimba): Promise<void> {
    const p = f.propriu;
    if (!p) return;
    f.propriu = null;
    if (f.sursa === "propriu") f.sursa = "";
    this.secundeTrecute += p.flux.secundeLive;
    p.asamblor.inchide();
    try {
      await p.flux.opreste();
    } catch {
      // fluxul era deja închis
    }
    p.asamblor.inchide();
  }

  private linieNoua(f: FirLimba, cheie: string, seg: Segment): void {
    const k = ++f.k;
    f.harta.set(cheie, k);
    f.linii.set(k, { k, text: seg.text, trad: seg.trad ?? "", limba: seg.limba, ms: Math.round(seg.start), rev: 1 });
    f.murdare.add(k);
    this.schimbat = true;
    // frazele vechi, deja trimise, nu mai primesc traducere: nu le mai ținem în pagină
    if (f.linii.size > PASTREAZA_LINII * 1.5) {
      const prag = f.k - PASTREAZA_LINII;
      for (const kk of [...f.linii.keys()]) if (kk <= prag && !f.murdare.has(kk)) f.linii.delete(kk);
      for (const [c, kk] of [...f.harta]) if (kk <= prag) f.harta.delete(c);
    }
  }

  private linieSchimbata(f: FirLimba, cheie: string, seg: Segment): void {
    const k = f.harta.get(cheie);
    const l = k === undefined ? undefined : f.linii.get(k);
    if (!l || k === undefined) return;
    l.text = seg.text;
    l.trad = seg.trad ?? "";
    l.limba = seg.limba;
    l.rev += 1;
    f.murdare.add(k);
    this.schimbat = true;
  }

  private deschisPrincipal(): void {
    const d = deschisDin(this.segPrincipal, this.provPrincipal);
    for (const f of this.fire.values()) if (f.sursa === "principal") this.seteazaDeschis(f, d);
  }

  private deschisPropriu(f: FirLimba, p: Propriu): void {
    if (f.propriu === p) this.seteazaDeschis(f, deschisDin(p.asamblor.deschis(), p.provizoriu));
  }

  /** Fraza deschisă pleacă la invitați doar când s-a schimbat (la fiecare pas se recalculează). */
  private seteazaDeschis(f: FirLimba, d: DeschisFir | null): void {
    if (acelasiDeschis(f.deschis, d)) return;
    f.deschis = d;
    this.schimbat = true;
  }

  private anuntaFluxuri(): void {
    const lista: FluxInvitati[] = [];
    for (const f of this.fire.values()) {
      if (f.sursa === "principal") lista.push({ limba: f.limba, sursa: "principal", stare: "live" });
      else if (f.sursa === "propriu") lista.push({ limba: f.limba, sursa: "propriu", stare: f.propriu?.stare ?? "conectare" });
    }
    this.opt.onFluxuri(lista);
  }
}
