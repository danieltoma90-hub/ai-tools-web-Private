// Bucățile de înregistrare încă neurcate, păstrate pe disc în browser (IndexedDB) până urcă: o cădere
// de internet, o pagină închisă cât încă urcau sau un calculator oprit brusc nu le mai pierd. Pagina
// următoare a ședinței le găsește și le urcă (MotorSedinta.urcaRamase). Pleacă:
//  - după ce au urcat (sau după ce serverul le-a refuzat de tot);
//  - la finalizarea și la ștergerea ședinței (api.ts);
//  - la deschiderea listei de ședințe, pentru ce nu mai e în curs pentru contul de acum (curataBucati);
//  - la ieșirea din cont, toate (stergeToateBucatile); celelalte file deschise nu le mai scriu;
//  - după PASTRARE_BUCATI_MS (7 zile): nu mai urcă și se șterg la prima deschidere a bazei. O ședință
//    oprită pentru moment se poate continua și după câteva zile, iar bucățile ei urcă atunci, dar sunetul
//    unei ședințe nu stă la nesfârșit pe calculator.
// Rămase sunt doar bucățile paginilor închise: o pagină care păstrează bucăți își ține o încuietoare în
// browser (Web Locks) cât e deschisă, iar browserul o eliberează singur când fila se închide sau cade.
import { BazaLocala, cerereIdb as cerere } from "./bazaLocala.ts";
import type { BucataPastrata } from "./motor";

const BAZA = "asistent-minuta-inregistrare";
const MAGAZIE = "bucati";
const INCUIETOARE = "asistent-minuta-pagina:";

/** Pagina de acum: bucățile ei sunt încă în lucru (le urcă motorul ei), nu rămase. O reîncărcare e o
 *  pagină nouă, deci găsește bucățile celei de dinainte. */
export const INSTANTA = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Cât rămâne pe calculator o bucată care n-a putut urca. */
export const PASTRARE_BUCATI_MS = 7 * 24 * 3600_000;

/** Bucata salvată la `salvat` mai urcă la `acum`? */
export function proaspata(salvat: number, acum: number): boolean {
  return acum - salvat < PASTRARE_BUCATI_MS;
}

type Inregistrare = BucataPastrata & { cheie: string; sid: string; instanta: string; salvat: number };

/** Ședința, rularea și partea, cu zerouri în față: bucățile unei ședințe se citesc în ordinea înregistrării. */
export function cheieBucata(sid: string, r: number, parte: number): string {
  return `${sid}|${String(r).padStart(3, "0")}|${String(parte).padStart(6, "0")}`;
}

/** Bucățile rămase de la paginile închise și din ultimele 7 zile, în ordinea înregistrării, fără câmpurile
 *  de pe disc. */
export function ramaseDin(lista: Inregistrare[], deschise: ReadonlySet<string>, acum = Date.now()): BucataPastrata[] {
  return lista
    .filter((x) => !deschise.has(x.instanta) && proaspata(x.salvat, acum))
    .sort((a, b) => (a.cheie < b.cheie ? -1 : a.cheie > b.cheie ? 1 : 0))
    .map(({ r, parte, start_ms, bucata, fila }) => ({ r, parte, start_ms, bucata, fila }));
}

let incuiata = false;
/** Pagina de acum își ține încuietoarea până se închide: altă filă deschisă pe aceeași ședință nu-i ia
 *  drept rămase bucățile pe care încă le urcă (le-ar urca a doua oară, iar semnarea din a doua filă
 *  șterge întâi de pe server bucata deja urcată). */
function tinePagina(): void {
  if (incuiata || typeof navigator === "undefined" || !navigator.locks) return;
  incuiata = true;
  void navigator.locks.request(INCUIETOARE + INSTANTA, () => new Promise<void>(() => {})).catch(() => {});
}

/** Paginile încă deschise: cea de acum și cele ale căror încuietori le ține browserul. */
export function deschiseDin(nume: (string | undefined)[]): Set<string> {
  const deschise = new Set([INSTANTA]);
  for (const n of nume) if (n?.startsWith(INCUIETOARE)) deschise.add(n.slice(INCUIETOARE.length));
  return deschise;
}

/** Încuietorile ținute acum în browser; fără Web Locks sau fără răspuns la timp, doar pagina de acum. */
export async function paginiDeschise(termenMs = 2000): Promise<Set<string>> {
  if (typeof navigator === "undefined" || !navigator.locks) return deschiseDin([]);
  let ceas: ReturnType<typeof setTimeout> | undefined;
  try {
    const stare = await Promise.race([
      navigator.locks.query(),
      new Promise<null>((ok) => {
        ceas = setTimeout(() => ok(null), termenMs);
      }),
    ]);
    return deschiseDin((stare?.held ?? []).map((l) => l.name));
  } catch {
    return deschiseDin([]);
  } finally {
    clearTimeout(ceas);
  }
}

/** Cheile de șters la curățenia din listă: ale ședințelor care nu mai sunt în curs. */
export function deStersBucati(chei: string[], pastreaza: (sid: string) => boolean): string[] {
  return chei.filter((k) => !pastreaza(k.slice(0, k.indexOf("|"))));
}

/** Baza se deschide o dată pe pagină și se stinge la ieșirea din cont (bazaLocala.ts); la prima
 *  deschidere pleacă bucățile mai vechi de 7 zile. */
const locala = new BazaLocala(
  BAZA,
  (db) => {
    db.createObjectStore(MAGAZIE, { keyPath: "cheie" });
  },
  (db) => curataVechi(db)
);

/** Bucățile mai vechi de 7 zile pleacă de pe disc. Sunt puține (doar cele care n-au putut urca), deci se
 *  parcurg toate, fără un index după ora salvării (care ar cere o versiune nouă a bazei). */
function curataVechi(db: IDBDatabase): Promise<void> {
  return new Promise((ok, nu) => {
    const acum = Date.now();
    const tx = db.transaction(MAGAZIE, "readwrite");
    const c = tx.objectStore(MAGAZIE).openCursor();
    c.onsuccess = () => {
      const k = c.result;
      if (!k) return;
      if (!proaspata(Number((k.value as Inregistrare).salvat), acum)) k.delete();
      k.continue();
    };
    tx.oncomplete = () => ok();
    tx.onerror = () => nu(tx.error ?? new Error("IndexedDB a refuzat curățenia."));
    tx.onabort = () => nu(tx.error ?? new Error("IndexedDB a renunțat la curățenie."));
  });
}

/** Toate bucățile unei ședințe: cheile încep cu `${sid}|`. */
const aleSedintei = (sid: string) => IDBKeyRange.bound(`${sid}|`, `${sid}|\uffff`);

async function magazie(mod: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await locala.baza()).transaction(MAGAZIE, mod).objectStore(MAGAZIE);
}

/** O bucată nouă, înainte să urce. Se împlinește abia când e scrisă pe disc („strict”): o pană de curent
 *  imediat după n-o mai pierde. */
export async function pastreazaBucata(sid: string, b: BucataPastrata): Promise<void> {
  tinePagina();
  const inreg: Inregistrare = { ...b, cheie: cheieBucata(sid, b.r, b.parte), sid, instanta: INSTANTA, salvat: Date.now() };
  const tx = (await locala.baza()).transaction(MAGAZIE, "readwrite", { durability: "strict" });
  tx.objectStore(MAGAZIE).put(inreg);
  await new Promise<void>((ok, nu) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => nu(tx.error ?? new Error("IndexedDB a refuzat bucata."));
    tx.onabort = () => nu(tx.error ?? new Error("IndexedDB a renunțat la bucată."));
  });
}

/** Bucata a urcat (sau serverul a refuzat-o de tot). */
export async function uitaBucata(sid: string, r: number, parte: number): Promise<void> {
  await cerere((await magazie("readwrite")).delete(cheieBucata(sid, r, parte)));
}

/** La deschiderea ședinței, la reluare și la finalizare: bucățile rămase de la paginile închise, în
 *  ordinea înregistrării. */
export async function bucatiRamase(sid: string): Promise<BucataPastrata[]> {
  if (!(await locala.exista())) return [];
  const lista = await cerere((await magazie("readonly")).getAll(aleSedintei(sid)) as IDBRequest<Inregistrare[]>);
  return ramaseDin(lista, await paginiDeschise());
}

/** La finalizarea și la ștergerea ședinței (api.ts). */
export async function stergeBucati(sid: string): Promise<void> {
  try {
    if (!(await locala.exista())) return;
    await cerere((await magazie("readwrite")).delete(aleSedintei(sid)));
  } catch {
    // baza ștearsă la ieșirea din cont sau indisponibilă: nu e nimic de șters
  }
}

/**
 * La deschiderea listei de ședințe: pleacă bucățile ședințelor care nu mai sunt în curs pentru contul de
 * acum (finalizate sau șterse în altă parte, ori ale altui cont din același browser). Un browser care n-a
 * păstrat niciodată bucăți nu primește o bază goală.
 */
export async function curataBucati(pastreaza: (sid: string) => boolean): Promise<void> {
  try {
    if (!(await locala.exista())) return;
    const db = await locala.baza();
    const chei = (await cerere(db.transaction(MAGAZIE, "readonly").objectStore(MAGAZIE).getAllKeys())).map(String);
    const sterse = deStersBucati(chei, pastreaza);
    if (!sterse.length) return;
    const m = db.transaction(MAGAZIE, "readwrite").objectStore(MAGAZIE);
    await Promise.all(sterse.map((k) => cerere(m.delete(k))));
  } catch {
    // se reîncearcă la următoarea deschidere a listei
  }
}

/** La ieșirea din cont: baza întreagă pleacă din browser. */
export function stergeToateBucatile(): Promise<void> {
  return locala.sterge();
}
