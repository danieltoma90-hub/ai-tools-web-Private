// Depozitul băncii de voci (voci.ts) în browser, în IndexedDB: fragmentele de voce ale vorbitorilor
// unei ședințe, ca recunoașterea vorbitorilor să treacă de o reîncărcare a paginii sau de o continuare
// din ciornă. Rămân doar în browserul care înregistrează (nu pleacă la server) și pleacă:
//  - la finalizarea și la ștergerea ședinței (api.ts);
//  - la deschiderea listei de ședințe, pentru ce nu mai e în curs pentru contul de acum (curataVoci);
//  - după PASTRARE_MS (nu se mai citesc și se șterg la prima deschidere a bazei);
//  - la ieșirea din cont, toate (stergeToateVocile); celelalte file deschise nu le mai scriu.
import type { DepozitVoci, IntrareVoce } from "./voci";

const BAZA = "asistent-minuta-voci";
const MAGAZIE = "fragmente";
/** Cât rămâne în browser un fragment al unei ședințe nefinalizate. */
export const PASTRARE_MS = 3 * 24 * 3600_000;

type Inregistrare = IntrareVoce & { cheie: string; sid: string; salvat: number };
type Cheie = { cheie: string; sid: string; salvat: number };

/** Fragmentul salvat la `salvat` mai poate fi folosit la `acum`? */
export function proaspat(salvat: number, acum: number): boolean {
  return acum - salvat < PASTRARE_MS;
}

/** Cheile de șters: ce e mai vechi de 3 zile și, dacă se știe ce ședințe sunt în curs, ce ține de altele. */
export function deSters(lista: Cheie[], acum: number, pastreaza?: (sid: string) => boolean): string[] {
  return lista.filter((x) => !proaspat(x.salvat, acum) || (pastreaza !== undefined && !pastreaza(x.sid))).map((x) => x.cheie);
}

let deschisa: Promise<IDBDatabase> | null = null;
/** După ieșirea din cont, din fila asta sau din alta, pagina nu mai folosește baza (până la încărcarea
 *  următoare): ce se termină după ieșire (o ștergere de ședință, o replică încheiată) n-o mai poate recrea. */
let stinsa = false;

function baza(): Promise<IDBDatabase> {
  if (stinsa) return Promise.reject(new Error("Baza de voci s-a șters la ieșirea din cont."));
  if (!deschisa) {
    const p = new Promise<IDBDatabase>((ok, nu) => {
      if (typeof indexedDB === "undefined") return nu(new Error("Browserul nu are IndexedDB."));
      const cerere = indexedDB.open(BAZA, 1);
      cerere.onupgradeneeded = () => {
        cerere.result.createObjectStore(MAGAZIE, { keyPath: "cheie" }).createIndex("salvat", "salvat");
      };
      cerere.onsuccess = () => {
        const db = cerere.result;
        // altă filă șterge baza (ieșirea din cont): conexiunea de aici nu o mai ține pe loc și nici nu
        // o mai recreează, de exemplu cu o replică încheiată cât ședința din fila asta merge mai departe
        db.onversionchange = (e) => {
          if (e.newVersion === null) stinsa = true;
          db.close();
          if (deschisa === p) deschisa = null;
        };
        ok(db);
      };
      cerere.onerror = () => nu(cerere.error ?? new Error("IndexedDB nu s-a deschis."));
    });
    deschisa = p;
    // la prima deschidere din pagină: ce a rămas de la ședințe nefinalizate de mai mult de 3 zile
    p.then(
      (db) => curata(db).catch(() => {}),
      () => {
        if (deschisa === p) deschisa = null;
      }
    );
  }
  return deschisa;
}

/** Toate fragmentele unei ședințe: cheile sunt `${sid}|${cod}`. */
const aleSedintei = (sid: string) => IDBKeyRange.bound(`${sid}|`, `${sid}|\uffff`);

function cerere<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, nu) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => nu(r.error ?? new Error("IndexedDB a refuzat cererea."));
  });
}

async function magazie(mod: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await baza()).transaction(MAGAZIE, mod).objectStore(MAGAZIE);
}

/** Cheile, cu ora salvării, fără să se citească sunetul. */
function chei(db: IDBDatabase): Promise<Cheie[]> {
  return new Promise((ok, nu) => {
    const r: Cheie[] = [];
    const c = db.transaction(MAGAZIE, "readonly").objectStore(MAGAZIE).index("salvat").openKeyCursor();
    c.onsuccess = () => {
      const k = c.result;
      if (!k) return ok(r);
      const cheie = String(k.primaryKey);
      r.push({ cheie, sid: cheie.slice(0, cheie.indexOf("|")), salvat: Number(k.key) });
      k.continue();
    };
    c.onerror = () => nu(c.error ?? new Error("IndexedDB a refuzat cererea."));
  });
}

async function curata(db: IDBDatabase, pastreaza?: (sid: string) => boolean): Promise<void> {
  const sterse = deSters(await chei(db), Date.now(), pastreaza);
  if (!sterse.length) return;
  const m = db.transaction(MAGAZIE, "readwrite").objectStore(MAGAZIE);
  await Promise.all(sterse.map((k) => cerere(m.delete(k))));
}

export const depozitVoci: DepozitVoci = {
  async citeste(sid) {
    const lista = await cerere((await magazie("readonly")).getAll(aleSedintei(sid)) as IDBRequest<Inregistrare[]>);
    const acum = Date.now();
    return lista.filter((x) => proaspat(x.salvat, acum)).map(({ cod, bucati, actualizat }) => ({ cod, bucati, actualizat }));
  },
  async scrie(sid, x) {
    const inreg: Inregistrare = { cod: x.cod, bucati: x.bucati, actualizat: x.actualizat, cheie: `${sid}|${x.cod}`, sid, salvat: Date.now() };
    await cerere((await magazie("readwrite")).put(inreg));
  },
  async sterge(sid) {
    await cerere((await magazie("readwrite")).delete(aleSedintei(sid)));
  },
};

/** La finalizarea și la ștergerea ședinței (api.ts). */
export function stergeVoci(sid: string): Promise<void> {
  return depozitVoci.sterge(sid).catch(() => {});
}

/**
 * La deschiderea listei de ședințe: pleacă ce e mai vechi de 3 zile și ce ține de ședințe care nu mai
 * sunt în curs pentru contul de acum (finalizate sau șterse în altă parte, ori ale altui cont din același
 * browser). Un browser care n-a păstrat niciodată fragmente nu primește o bază goală.
 */
export async function curataVoci(pastreaza: (sid: string) => boolean): Promise<void> {
  try {
    if (typeof indexedDB === "undefined") return;
    if (typeof indexedDB.databases === "function" && !(await indexedDB.databases()).some((d) => d.name === BAZA)) return;
    await curata(await baza(), pastreaza);
  } catch {
    // se reîncearcă la următoarea deschidere a listei
  }
}

/** La ieșirea din cont: baza întreagă pleacă din browser. */
export async function stergeToateVocile(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  stinsa = true;
  const p = deschisa;
  deschisa = null;
  if (p) (await p.catch(() => null))?.close();
  await new Promise<void>((ok) => {
    // o filă care încă ține baza deschisă o închide la cerere (onversionchange); ieșirea nu așteaptă după ea
    const ceas = setTimeout(ok, 1500);
    const gata = () => {
      clearTimeout(ceas);
      ok();
    };
    try {
      const r = indexedDB.deleteDatabase(BAZA);
      r.onsuccess = gata;
      r.onerror = gata;
    } catch {
      gata();
    }
  });
}
