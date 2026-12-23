// Id-ul filei (lib/asistent/fila.ts): serverul lasă o singură filă să înregistreze o ședință, iar fila
// se recunoaște după id. Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { Fila } from "../lib/asistent/fila.ts";

/** sessionStorage simulat: o filă duplicată primește o copie a lui. */
class DepozitFals {
  constructor(readonly m = new Map<string, string>()) {}
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  copie() {
    return new DepozitFals(new Map(this.m));
  }
}

let n = 0;
const nou = () => `id${++n}`;

test("O filă nouă își face un id și îl păstrează cât e deschisă", () => {
  const f = new Fila(new DepozitFals(), nou);
  const id = f.id();
  assert.equal(f.id(), id);
  assert.equal(f.id(), id);
});

test("După reîncărcare, fila are același id (pagina veche l-a eliberat la închidere)", () => {
  const st = new DepozitFals();
  const veche = new Fila(st, nou);
  const id = veche.id();
  veche.elibereaza(); // pagehide
  assert.equal(new Fila(st, nou).id(), id);
});

test("O filă duplicată cât originalul e deschis primește alt id (copia sessionStorage nu e eliberată)", () => {
  const st = new DepozitFals();
  const original = new Fila(st, nou);
  const id = original.id();
  const duplicat = new Fila(st.copie(), nou);
  assert.notEqual(duplicat.id(), id);
  assert.equal(original.id(), id, "originalul rămâne cu id-ul lui");
});

test("Reîncărcată de două ori la rând, fila rămâne cu același id; un duplicat făcut între timp nu-l ia", () => {
  const st = new DepozitFals();
  const a = new Fila(st, nou);
  const id = a.id();
  a.elibereaza();
  const b = new Fila(st, nou);
  assert.equal(b.id(), id);
  const duplicat = new Fila(st.copie(), nou); // b e încă deschisă: id-ul ei nu mai e eliberat
  assert.notEqual(duplicat.id(), id);
  b.elibereaza();
  assert.equal(new Fila(st, nou).id(), id);
});

test("Fără sessionStorage (blocat de browser), fila are totuși un id, același cât e deschisă", () => {
  const f = new Fila(null, nou);
  const id = f.id();
  assert.ok(id);
  assert.equal(f.id(), id);
  f.elibereaza();
});
