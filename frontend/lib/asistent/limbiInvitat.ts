// Limbile pe care le urmărește un invitat la traducerea live: una, sau două în coloane alăturate (de
// exemplu turca pentru un coleg și engleza pentru altul). Cele două coloane nu arată niciodată aceeași
// limbă: alegerea limbii celeilalte coloane le schimbă între ele. Fiecare limbă în afară de cea a
// gazdei costă un flux Soniox cât timp o citește cineva, oricâți invitați ar citi-o.
import type { DeschisFir, Limba, LinieFir } from "./tipuri";

/** Ordinea în care se propune a doua limbă: engleza, apoi turca, apoi româna. */
const PREFERATE: readonly Limba[] = ["en", "tr", "ro"];

/** A doua coloană, când se deschide: limba aleasă data trecută, dacă nu e chiar cea din prima;
 *  altfel prima dintre engleză, turcă și română care diferă de ea. */
export function aDouaLimba(prima: Limba, salvata: string | null | undefined): Limba {
  const s = PREFERATE.find((l) => l === salvata);
  if (s && s !== prima) return s;
  return PREFERATE.find((l) => l !== prima) as Limba;
}

/** Limbile coloanelor după ce invitatul alege `noua` în coloana `coloana`. */
export function alegeInColoana(limbi: readonly [Limba, Limba], coloana: 0 | 1, noua: Limba): [Limba, Limba] {
  const [a, b] = limbi;
  if (coloana === 0) return noua === b ? [b, a] : [noua, b];
  return noua === a ? [b, a] : [a, noua];
}

/** Ce limbi citește pagina acum, în ordinea coloanelor (le spune și serverului, la fiecare citire). */
export function limbiCerute(limbi: readonly [Limba, Limba], doua: boolean): Limba[] {
  return doua ? [limbi[0], limbi[1]] : [limbi[0]];
}

/** Ce citește pagina dintr-o limbă: frazele închise, fraza deschisă și dacă gazda a pornit-o. */
export type DateLimba = { linii: LinieFir[]; deschis: DeschisFir | null; pornita: boolean };
export type FireLimbi = Partial<Record<Limba, DateLimba>>;

/** La încheiere, fraza deschisă dispare din fiecare coloană; textul rămâne. */
export function faraDeschis(v: FireLimbi): FireLimbi {
  const noi: FireLimbi = {};
  for (const [l, d] of Object.entries(v) as [Limba, DateLimba][]) noi[l] = { ...d, deschis: null, pornita: false };
  return noi;
}

/** Coloanele după răspunsul limbii `l`: rămân doar limbile de pe ecran (`pe`), iar `l` își ia datele noi.
 *  La încheiere toate citirile se opresc la primul răspuns, iar al celeilalte coloane nu mai e citit:
 *  fraza deschisă dispare deci de aici din toate coloanele. */
export function cuRaspuns(v: FireLimbi, pe: readonly Limba[], l: Limba, date: DateLimba, incheiata: boolean): FireLimbi {
  const noi: FireLimbi = {};
  for (const k of pe) if (k !== l && v[k]) noi[k] = v[k];
  noi[l] = date;
  return incheiata ? faraDeschis(noi) : noi;
}
