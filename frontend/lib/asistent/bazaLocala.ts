// O bază IndexedDB a modulului, în browser: fragmentele de voce (vociIdb.ts) și bucățile de
// înregistrare încă neurcate (bucatiIdb.ts). Se deschide o dată pe pagină și se „stinge” la ieșirea
// din cont, din fila asta sau din alta: după aceea pagina nu o mai folosește până la încărcarea
// următoare, așa că ce se termină după ieșire (o ștergere de ședință, o replică încheiată, o bucată
// urcată) n-o mai poate redeschide și recrea.

export class BazaLocala {
  private deschisa: Promise<IDBDatabase> | null = null;
  private stinsa = false;

  constructor(
    private readonly nume: string,
    /** La crearea bazei: magaziile și indexurile ei. */
    private readonly creeaza: (db: IDBDatabase) => void,
    /** La prima deschidere din pagină (de exemplu, curățenia a ce e prea vechi). */
    private readonly laDeschidere?: (db: IDBDatabase) => Promise<void>,
    /** Cât se așteaptă deschiderea bazei sau răspunsul dacă există: în unele browsere IndexedDB rămâne
     *  agățat, iar pagina (pornirea înregistrării, finalizarea) nu stă după el. */
    private readonly termenMs = 5000
  ) {}

  baza(): Promise<IDBDatabase> {
    if (this.stinsa) return Promise.reject(new Error("Datele din browser s-au șters la ieșirea din cont."));
    if (!this.deschisa) {
      const p = new Promise<IDBDatabase>((ok, nu) => {
        if (typeof indexedDB === "undefined") return nu(new Error("Browserul nu are IndexedDB."));
        let expirata = false;
        const ceas = setTimeout(() => {
          expirata = true;
          nu(new Error("IndexedDB nu răspunde."));
        }, this.termenMs);
        const cerere = indexedDB.open(this.nume, 1);
        cerere.onupgradeneeded = () => this.creeaza(cerere.result);
        cerere.onsuccess = () => {
          const db = cerere.result;
          // pagina a renunțat între timp (cererea următoare deschide din nou)
          if (expirata) return db.close();
          clearTimeout(ceas);
          // altă filă șterge baza (ieșirea din cont): conexiunea de aici nu o mai ține pe loc și nici nu
          // o mai recreează, de exemplu cu o replică încheiată cât ședința din fila asta merge mai departe
          db.onversionchange = (e) => {
            if (e.newVersion === null) this.stinsa = true;
            db.close();
            if (this.deschisa === p) this.deschisa = null;
          };
          ok(db);
        };
        cerere.onerror = () => {
          clearTimeout(ceas);
          nu(cerere.error ?? new Error("IndexedDB nu s-a deschis."));
        };
      });
      this.deschisa = p;
      p.then(
        (db) => this.laDeschidere?.(db).catch(() => {}),
        () => {
          if (this.deschisa === p) this.deschisa = null;
        }
      );
    }
    return this.deschisa;
  }

  /** Baza există deja în browser? Se întreabă fără s-o deschidă, ca un browser care n-a păstrat
   *  niciodată nimic să nu primească o bază goală. Fără răspuns la timp, se socotește că nu există. */
  async exista(): Promise<boolean> {
    if (typeof indexedDB === "undefined") return false;
    if (this.deschisa) return true;
    // fără databases() (browsere mai vechi) nu se poate ști fără s-o deschidă
    if (typeof indexedDB.databases !== "function") return true;
    let ceas: ReturnType<typeof setTimeout> | undefined;
    const lista = await Promise.race([
      indexedDB.databases().catch(() => null),
      new Promise<null>((ok) => {
        ceas = setTimeout(() => ok(null), this.termenMs);
      }),
    ]).finally(() => clearTimeout(ceas));
    return !!lista?.some((d) => d.name === this.nume);
  }

  /** La ieșirea din cont: baza întreagă pleacă din browser, iar pagina nu o mai folosește. */
  async sterge(): Promise<void> {
    if (typeof indexedDB === "undefined") return;
    this.stinsa = true;
    const p = this.deschisa;
    this.deschisa = null;
    if (p) (await p.catch(() => null))?.close();
    await new Promise<void>((ok) => {
      // o filă care încă ține baza deschisă o închide la cerere (onversionchange); ieșirea nu așteaptă după ea
      const ceas = setTimeout(ok, 1500);
      const gata = () => {
        clearTimeout(ceas);
        ok();
      };
      try {
        const r = indexedDB.deleteDatabase(this.nume);
        r.onsuccess = gata;
        r.onerror = gata;
      } catch {
        gata();
      }
    });
  }
}

export function cerereIdb<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, nu) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => nu(r.error ?? new Error("IndexedDB a refuzat cererea."));
  });
}
