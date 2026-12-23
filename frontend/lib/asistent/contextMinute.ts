// Minutele făcute cu asistentul, de bifat pentru contextul ședinței (Pregătire · Pasul 3), și textul
// scurt despre context din ședință. Lista vine de la server deja ordonată: întâi ședințele cu
// partenerul ședinței, apoi celelalte, fiecare grup de la cea mai nouă.
import type { DocContext } from "./tipuri";

/** Câte documente intră în contextul unei ședințe (la fel ca pe server). */
export const MAX_DOCUMENTE_CONTEXT = 30;

/** Minutele de arătat: cele cu partenerul ședinței, iar cu `toti` și cele cu ceilalți parteneri. */
export function minuteVizibile(lista: DocContext[], toti: boolean): DocContext[] {
  return toti ? lista : lista.filter((d) => d.acelasi_partener);
}

/** Bifa unui document: îl pune la coadă o singură dată sau îl scoate. Peste limită întoarce
 *  aceeași listă, ca pagina să poată spune de ce nu s-a adăugat. */
export function comutaDoc(alese: DocContext[], d: DocContext, bifat: boolean, max = MAX_DOCUMENTE_CONTEXT): DocContext[] {
  const rest = alese.filter((x) => x.id !== d.id);
  if (!bifat) return rest;
  if (rest.length === alese.length && alese.length >= max) return alese;
  return [...rest, d];
}

/** „Bifează toate”: ce era bifat rămâne, iar cele din listă se adaugă la coadă, până la limită. */
export function bifeazaToate(alese: DocContext[], lista: DocContext[], max = MAX_DOCUMENTE_CONTEXT): DocContext[] {
  const bifate = new Set(alese.map((d) => d.id));
  return [...alese, ...lista.filter((d) => !bifate.has(d.id))].slice(0, max);
}

/** Rezultatele căutării de arătat sub ea: fără ședințele care se văd deja în lista de minute. */
export function gasiteAfisate(gasite: DocContext[], minute: DocContext[] | null): DocContext[] {
  const inLista = new Set((minute ?? []).map((d) => d.id));
  return gasite.filter((d) => d.sursa !== "sesiune" || !inLista.has(d.id));
}

/** Motivul pentru care căutarea a găsit o ședință („vorbește despre: …”), arătat în lista de minute. */
export function motiveSesiuni(gasite: DocContext[]): Map<string, string> {
  return new Map(gasite.filter((d) => d.sursa === "sesiune" && d.motiv).map((d) => [d.id, d.motiv as string]));
}

function numar(n: number, unu: string, multe: string): string {
  if (n === 1) return unu;
  const r = n % 100;
  return `${n} ${r === 0 || r >= 20 ? "de " : ""}${multe}`;
}

/** „2 minute anterioare și un document”: ce are asistentul în context, în afară de transcriere. */
export function descriereContext(docs: DocContext[]): string {
  const minute = docs.filter((d) => d.sursa === "sesiune").length;
  const documente = docs.length - minute;
  return [
    minute ? numar(minute, "o minută anterioară", "minute anterioare") : "",
    documente ? numar(documente, "un document", "documente") : "",
  ]
    .filter(Boolean)
    .join(" și ");
}
