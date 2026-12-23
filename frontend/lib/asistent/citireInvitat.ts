// Citirea paginii invitatului (Traducere live): câte o buclă pentru fiecare limbă de pe ecran, cu același
// bilet. Fiecare citire trimite înapoi amprenta `v` primită la cea dinainte și cere serverului să aștepte
// (ASTEAPTA_S) până apare ceva nou: răspunsul pleacă de pe server imediat ce gazda trimite o frază, iar
// bucla citește din nou pe loc. O coloană nu așteaptă după cealaltă. Un server de dinainte (fără `v` în
// răspuns) răspunde pe loc: atunci bucla citește, ca până acum, o dată pe secundă.
import type { RaspunsFirInvitat } from "./tipuri";

/** Cât poate ține serverul o citire fără noutăți (el o taie la 25 s). */
export const ASTEAPTA_S = 20;
/** Ritmul pe un server de dinainte, care nu știe să aștepte. */
export const CITIRE_MS = 1000;
/** Pază: chiar dacă serverul ar răspunde mereu pe loc, o coloană nu citește mai des de atât. */
export const MIN_INTRE_CITIRI_MS = 150;
const REINTRA_DUPA_MS = 300;

/** De unde citește o limbă: versiunea frazelor văzute și amprenta primită. */
export type Pozitie = { ver: number; v?: string };
/** Ce face bucla după o eroare: reîncearcă după atâtea ms, cere întâi un bilet nou sau se oprește. */
export type DupaEroare = number | "bilet" | "gata";

/** Pornește citirea limbilor de pe ecran; întoarce oprirea (care anulează și cererile în drum). */
export function pornesteCitirea<L extends string>(o: {
  limbi: readonly L[];
  /** Pozițiile fiecărei limbi; bucla le ține la zi, ca o limbă păstrată să continue de unde a rămas. */
  pozitii: Map<L, Pozitie>;
  citeste: (limba: L, p: { dupa: number; v?: string; asteapta: number }, semnal: AbortSignal) => Promise<RaspunsFirInvitat>;
  /** Un bilet nou (cel vechi a expirat sau serverul a repornit). */
  reintra: () => Promise<void>;
  /** Pagina are bilet. După reîncărcare tabul ține doar id-ul invitatului: bucla cere întâi biletul,
   *  în loc să citească cu unul gol și să fie respinsă. */
  areBilet?: () => boolean;
  laRaspuns: (limba: L, r: RaspunsFirInvitat) => void;
  laEroare: (e: unknown) => DupaEroare;
  dormi?: (ms: number) => Promise<void>;
  acum?: () => number;
}): () => void {
  const oprire = new AbortController();
  let viu = true;
  let intrare: Promise<void> | null = null;
  const dormi = o.dormi ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const acum = o.acum ?? Date.now;
  const opreste = () => {
    if (!viu) return;
    viu = false;
    oprire.abort();
  };
  // două coloane cu biletul expirat cer unul singur
  const reintra = () =>
    (intrare ??= o.reintra().finally(() => {
      intrare = null;
    }));

  async function bucla(limba: L) {
    let biletNou = false;
    while (viu) {
      const inceput = acum();
      let pauza = 0;
      try {
        if (biletNou || (o.areBilet && !o.areBilet())) {
          await reintra();
          biletNou = false;
        }
        const p = o.pozitii.get(limba) ?? { ver: 0 };
        const r = await o.citeste(limba, { dupa: p.ver, v: p.v, asteapta: ASTEAPTA_S }, oprire.signal);
        if (!viu) return;
        o.pozitii.set(limba, { ver: r.ver, v: r.v });
        o.laRaspuns(limba, r);
        if (r.stare === "incheiata") {
          opreste(); // gata: textul rămâne pe ecran, cererile se opresc
          return;
        }
        pauza = r.v === undefined ? CITIRE_MS : Math.max(0, MIN_INTRE_CITIRI_MS - (acum() - inceput));
      } catch (e) {
        if (!viu) return;
        const d = o.laEroare(e);
        if (d === "gata") {
          opreste();
          return;
        }
        if (d === "bilet") {
          biletNou = true;
          pauza = REINTRA_DUPA_MS;
        } else pauza = d;
      }
      if (pauza > 0) await dormi(pauza);
    }
  }

  for (const l of o.limbi) void bucla(l);
  return opreste;
}
