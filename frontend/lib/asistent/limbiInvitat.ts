// Limbile pe care le urmărește un invitat la traducerea live: una, sau două în coloane alăturate (de
// exemplu turca pentru un coleg și engleza pentru altul). Cele două coloane nu arată niciodată aceeași
// limbă: alegerea limbii celeilalte coloane le schimbă între ele. Fiecare limbă în afară de cea a
// gazdei costă un flux Soniox cât timp o citește cineva, oricâți invitați ar citi-o.
import type { Limba } from "./tipuri";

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
