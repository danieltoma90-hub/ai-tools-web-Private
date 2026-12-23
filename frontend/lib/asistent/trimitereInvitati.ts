// Când trimite laptopul gazdei firele invitaților la server (vezi invitati.ts). Cât sunt invitați
// conectați, orice schimbare pleacă la primul pas liber: citirea lor așteaptă pe server și primește
// fraza imediat ce ajunge acolo. Fără schimbări pleacă doar semnul de viață, din care gazda află și ce
// limbi se cer. Un singur lot e în drum la un moment dat.
import type { DeschisFir } from "./tipuri";

/** Semnul de viață, cât sunt invitați conectați (și din el află gazda ce limbi se cer). */
export const TRIMITE_CU_INVITATI_MS = 800;
export const TRIMITE_FARA_INVITATI_MS = 3000;
/** O schimbare pleacă cel mult o dată la atât de la trimiterea dinainte. */
export const TRIMITE_LA_SCHIMBARE_MS = 250;
/** Cu mai mult de AGLOMERAT invitați conectați, mai rar: fiecare trimitere trezește citirea fiecăruia. */
export const TRIMITE_LA_SCHIMBARE_AGLOMERAT_MS = 750;
export const AGLOMERAT = 5;
/** După o trimitere căzută, atât timp doar semnul de viață, ca să nu batem un server căzut. */
export const DUPA_ESEC_MS = 2000;

export function deTrimis(o: {
  acum: number;
  /** Când a plecat lotul dinainte. */
  ultima: number;
  inZbor: boolean;
  /** Câte limbi se cer (0 = niciun invitat conectat). */
  cerute: number;
  /** S-a schimbat ceva de la lotul dinainte. */
  schimbat: boolean;
  /** Invitații conectați acum. */
  conectati: number;
  /** Când a căzut ultima trimitere. */
  esec: number;
}): boolean {
  if (o.inZbor) return false;
  const trecut = o.acum - o.ultima;
  if (trecut >= (o.cerute ? TRIMITE_CU_INVITATI_MS : TRIMITE_FARA_INVITATI_MS)) return true;
  if (!o.cerute || !o.schimbat || o.acum - o.esec < DUPA_ESEC_MS) return false;
  return trecut >= (o.conectati > AGLOMERAT ? TRIMITE_LA_SCHIMBARE_AGLOMERAT_MS : TRIMITE_LA_SCHIMBARE_MS);
}

/** Fraza deschisă e aceeași (nu e nimic nou de trimis) doar cu același text, traducere și limbă. */
export function acelasiDeschis(a: DeschisFir | null, b: DeschisFir | null): boolean {
  if (!a || !b) return a === b;
  return a.text === b.text && a.trad === b.trad && a.limba === b.limba;
}
