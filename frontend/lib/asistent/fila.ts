// Id-ul filei. Serverul lasă o singură filă să înregistreze o ședință și o recunoaște după acest id
// (al doilea tab sau al doilea laptop doar citește). Id-ul stă în sessionStorage, ca o reîncărcare a
// filei să rămână aceeași filă. O filă duplicată primește însă o copie a sessionStorage, deci și id-ul:
// ca s-o deosebim, pagina își eliberează id-ul abia la închidere (pagehide). La deschidere, un id
// eliberat e al unei reîncărcări și se păstrează; unul neeliberat înseamnă că fila din care s-a copiat
// e încă deschisă, iar fila nouă își face altul.

type Depozit = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const CHEIE = "asistent:fila";
const LIBER = "asistent:fila:liber";

export class Fila {
  private _id: string | null = null;

  constructor(
    private readonly st: Depozit | null,
    private readonly nou: () => string
  ) {}

  id(): string {
    if (this._id) return this._id;
    const vechi = this.citeste(CHEIE);
    this._id = vechi && this.citeste(LIBER) === vechi ? vechi : this.nou();
    this.scrie(CHEIE, this._id);
    this.sterge(LIBER);
    return this._id;
  }

  /** La închiderea paginii: pagina următoare din aceeași filă (reîncărcarea) își reia id-ul. */
  elibereaza(): void {
    if (this._id) this.scrie(LIBER, this._id);
  }

  // sessionStorage poate fi blocat de browser: fila are atunci un id doar cât e deschisă
  private citeste(k: string): string | null {
    try {
      return this.st?.getItem(k) ?? null;
    } catch {
      return null;
    }
  }

  private scrie(k: string, v: string): void {
    try {
      this.st?.setItem(k, v);
    } catch {
      // blocat
    }
  }

  private sterge(k: string): void {
    try {
      this.st?.removeItem(k);
    } catch {
      // blocat
    }
  }
}

let fila: Fila | null = null;

/** Id-ul filei în care rulează pagina (același cât pagina e deschisă). */
export function idFila(): string {
  if (!fila) {
    let st: Depozit | null = null;
    try {
      st = window.sessionStorage;
    } catch {
      // blocat
    }
    // randomUUID cere https sau localhost; pe o adresă din rețeaua locală nu există
    const nou = () =>
      typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const f = new Fila(st, nou);
    window.addEventListener("pagehide", () => f.elibereaza());
    fila = f;
  }
  return fila.id();
}
