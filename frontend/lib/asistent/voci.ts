// Banca de voci: pentru fiecare cod de vorbitor, cele mai noi ~6 s din vocea lui (PCM 16 kHz mono),
// strânse din tokenii finali ai fluxului Soniox și din sunetul trimis.
//
// La ce folosește: după o continuare (o reîncărcare, schimbarea limbii, o conexiune nouă), Soniox își
// numerotează vorbitorii de la capăt, iar pagina le dă coduri noi. Recunoașterea (recunoastere.ts)
// trimite fragmentele de aici, împreună cu câteva secunde din vocea nouă, pe un flux separat și vede
// dacă vocea nouă e a cuiva cunoscut.
//
// Banca trăiește cât pagina (peste fluxurile pornite și oprite) și se păstrează în browser (depozitul,
// IndexedDB în pagină), ca să treacă de o reîncărcare; se șterge la finalizarea ședinței.
// Orele sunt ale ședinței (ms), ca la tokenii fluxului.

/** Cât sunet păstrează banca pentru un cod: ~6 s de vorbire, cu marginile de 200 ms. */
export const FRAGMENT_MS = 6400;
/** O replică se închide la atâta vorbire, ca sunetul ei să fie încă în inel. */
const REPLICA_MAX_MS = 6000;
/** Sub atât, o replică (o interjecție, vorbire peste altcineva) nu intră în bancă. */
const REPLICA_MIN_MS = 1000;
/** Între doi tokeni ai aceleiași replici. */
const PAUZA_MS = 800;
/** Sunetul din jurul replicii: tokenii Soniox marchează începutul cuvintelor, nu și sfârșitul lor. */
const MARGINE_MS = 200;
/** Fără token nou atâta sunet, replica s-a încheiat (tokenii finali vin la ~6 s după vorbire). */
const ASEZARE_MS = 8000;
const INEL_MS = 30_000;
const BUCATA_MS = 100;
const ESANTIOANE_MS = 16;
/** O bucată mai scurtă rămasă din tăierea replicii celei mai vechi nu mai merită păstrată. */
const REST_MIN_MS = 1000;

export type BucataVoce = { start: number; end: number; pcm: Int16Array };
export type IntrareVoce = {
  cod: string;
  bucati: BucataVoce[];
  /** Sfârșitul ultimei bucăți, pe ceasul ședinței: fragmentul cel mai nou al unei persoane câștigă. */
  actualizat: number;
};

export interface DepozitVoci {
  citeste(sid: string): Promise<IntrareVoce[]>;
  scrie(sid: string, intrare: IntrareVoce): Promise<void>;
  sterge(sid: string): Promise<void>;
}

type Replica = { cod: string; a: number; b: number; ultim: number };

export class BancaVoci {
  private inel: { ms: number; pcm: Int16Array }[] = [];
  private ultimAudio = -Infinity;
  private deschisa: Replica | null = null;
  private intrari = new Map<string, IntrareVoce>();
  private total = new Map<string, number>();

  constructor(private readonly o: { sid?: string; depozit?: DepozitVoci } = {}) {}

  /** Ce s-a păstrat înainte (o reîncărcare, altă filă): rămâne fragmentul mai nou. */
  async incarca(): Promise<void> {
    const { sid, depozit } = this.o;
    if (!sid || !depozit) return;
    let lista: IntrareVoce[];
    try {
      lista = await depozit.citeste(sid);
    } catch {
      return;
    }
    for (const x of lista) {
      const aici = this.intrari.get(x.cod);
      if (!aici || aici.actualizat < x.actualizat) this.intrari.set(x.cod, x);
    }
  }

  /** O bucată de 100 ms din sunetul trimis. Întoarce codul unei replici încheiate acum, dacă e una. */
  pcm(pcm: Int16Array, ms: number): string | null {
    this.inel.push({ ms, pcm });
    while (this.inel.length && this.inel[0].ms < ms - INEL_MS) this.inel.shift();
    this.ultimAudio = Math.max(this.ultimAudio, ms + BUCATA_MS);
    const d = this.deschisa;
    return d && this.ultimAudio - d.b > ASEZARE_MS ? this.inchide() : null;
  }

  /** Un token final. Întoarce codul unei replici încheiate acum, dacă e una. */
  token(cod: string, start: number, end: number): string | null {
    const d = this.deschisa;
    if (d && d.cod === cod && start - d.ultim <= PAUZA_MS && end - d.a <= REPLICA_MAX_MS) {
      d.b = Math.max(d.b, end);
      d.ultim = Math.max(d.ultim, start);
      return null;
    }
    const inchisa = this.inchide();
    this.deschisa = { cod, a: start, b: end, ultim: start };
    return inchisa;
  }

  /** Replica deschisă intră în bancă (la pauză, la oprire). Întoarce codul ei, dacă a intrat. */
  inchide(): string | null {
    const d = this.deschisa;
    this.deschisa = null;
    if (!d || d.b - d.a < REPLICA_MIN_MS) return null;
    const a = d.a - MARGINE_MS;
    const b = d.b + MARGINE_MS;
    const bucati = this.inel.filter((x) => x.ms + BUCATA_MS > a && x.ms < b);
    if (!bucati.length) return null;
    const pcm = new Int16Array(bucati.reduce((s, x) => s + x.pcm.length, 0));
    let i = 0;
    for (const x of bucati) {
      pcm.set(x.pcm, i);
      i += x.pcm.length;
    }
    const noua: BucataVoce = { start: bucati[0].ms, end: bucati[bucati.length - 1].ms + BUCATA_MS, pcm };
    const vechi = this.intrari.get(d.cod);
    const intrare: IntrareVoce = { cod: d.cod, bucati: taie([...(vechi?.bucati ?? []), noua]), actualizat: noua.end };
    this.intrari.set(d.cod, intrare);
    this.total.set(d.cod, (this.total.get(d.cod) ?? 0) + (d.b - d.a));
    const { sid, depozit } = this.o;
    if (sid && depozit) void depozit.scrie(sid, intrare).catch(() => {});
    return d.cod;
  }

  fragment(cod: string): IntrareVoce | undefined {
    return this.intrari.get(cod);
  }

  /** Sunetul păstrat pentru un cod, în ms (cu marginile). */
  ms(cod: string): number {
    return (this.intrari.get(cod)?.bucati ?? []).reduce((s, x) => s + (x.end - x.start), 0);
  }

  /** Toată vorbirea unui cod strânsă în pagina asta (nu doar ce s-a păstrat), în ms. */
  totalMs(cod: string): number {
    return this.total.get(cod) ?? 0;
  }

  coduri(): string[] {
    return [...this.intrari.keys()];
  }

  /** La finalizarea ședinței: nu mai rămâne nimic, nici în pagină, nici în browser. */
  async sterge(): Promise<void> {
    this.intrari.clear();
    this.total.clear();
    this.deschisa = null;
    const { sid, depozit } = this.o;
    if (sid && depozit) await depozit.sterge(sid).catch(() => {});
  }
}

/** Cele mai noi bucăți, cel mult FRAGMENT_MS; cea mai veche dintre ele se taie de la început. */
function taie(bucati: BucataVoce[]): BucataVoce[] {
  const pastrate: BucataVoce[] = [];
  let total = 0;
  for (let i = bucati.length - 1; i >= 0; i--) {
    const x = bucati[i];
    const d = x.end - x.start;
    if (total + d <= FRAGMENT_MS) {
      pastrate.unshift(x);
      total += d;
      continue;
    }
    const rest = Math.floor((FRAGMENT_MS - total) / BUCATA_MS) * BUCATA_MS;
    if (rest >= REST_MIN_MS || (!pastrate.length && rest > 0)) {
      const tai = d - rest;
      pastrate.unshift({ start: x.start + tai, end: x.end, pcm: x.pcm.slice(tai * ESANTIOANE_MS) });
    }
    break;
  }
  return pastrate;
}
