// Depozitul băncii de voci (voci.ts) în browser, în IndexedDB: fragmentele de voce ale vorbitorilor
// unei ședințe, ca recunoașterea vorbitorilor să treacă de o reîncărcare a paginii sau de o continuare
// din ciornă. Rămân doar în browserul care înregistrează (nu pleacă la server) și se șterg la
// finalizarea ședinței; ce rămâne de la o ședință nefinalizată se șterge după PASTRARE_MS.
import type { DepozitVoci, IntrareVoce } from "./voci";

const BAZA = "asistent-minuta-voci";
const MAGAZIE = "fragmente";
const PASTRARE_MS = 3 * 24 * 3600_000;

type Inregistrare = IntrareVoce & { cheie: string; sid: string; salvat: number };

let deschisa: Promise<IDBDatabase> | null = null;

function baza(): Promise<IDBDatabase> {
  if (!deschisa) {
    const p = new Promise<IDBDatabase>((ok, nu) => {
      if (typeof indexedDB === "undefined") return nu(new Error("Browserul nu are IndexedDB."));
      const cerere = indexedDB.open(BAZA, 1);
      cerere.onupgradeneeded = () => {
        cerere.result.createObjectStore(MAGAZIE, { keyPath: "cheie" }).createIndex("salvat", "salvat");
      };
      cerere.onsuccess = () => ok(cerere.result);
      cerere.onerror = () => nu(cerere.error ?? new Error("IndexedDB nu s-a deschis."));
    });
    deschisa = p;
    // la prima deschidere din pagină: ce a rămas de la ședințe nefinalizate de mai mult de 3 zile
    p.then(curataVechi, () => {
      if (deschisa === p) deschisa = null;
    });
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

function curataVechi(db: IDBDatabase): void {
  try {
    const m = db.transaction(MAGAZIE, "readwrite").objectStore(MAGAZIE);
    const c = m.index("salvat").openCursor(IDBKeyRange.upperBound(Date.now() - PASTRARE_MS));
    c.onsuccess = () => {
      const cursor = c.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
  } catch {
    // curățenia se reîncearcă la următoarea pagină
  }
}

export const depozitVoci: DepozitVoci = {
  async citeste(sid) {
    const lista = await cerere((await magazie("readonly")).getAll(aleSedintei(sid)) as IDBRequest<Inregistrare[]>);
    return lista.map(({ cod, bucati, actualizat }) => ({ cod, bucati, actualizat }));
  },
  async scrie(sid, x) {
    const inreg: Inregistrare = { cod: x.cod, bucati: x.bucati, actualizat: x.actualizat, cheie: `${sid}|${x.cod}`, sid, salvat: Date.now() };
    await cerere((await magazie("readwrite")).put(inreg));
  },
  async sterge(sid) {
    await cerere((await magazie("readwrite")).delete(aleSedintei(sid)));
  },
};

/** La finalizarea ședinței (și de acolo unde se finalizează fără pagina ședinței). */
export function stergeVoci(sid: string): Promise<void> {
  return depozitVoci.sterge(sid).catch(() => {});
}
