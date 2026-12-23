// Cât rămân fragmentele de voce în browser (lib/asistent/vociIdb.ts): cel mult 3 zile, și doar pentru
// ședințele încă în curs (live sau ciornă) ale celui care deschide modulul. Partea cu IndexedDB se
// verifică în proba din Chrome; aici, regula.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { curataVoci, depozitVoci, deSters, PASTRARE_MS, proaspat, stergeToateVocile, stergeVoci } from "../lib/asistent/vociIdb.ts";

const ZI = 24 * 3600_000;
const acum = 10 * ZI;
const inreg = (cheie: string, salvat: number) => ({ cheie, sid: cheie.split("|")[0], salvat });

test("Un fragment mai vechi de 3 zile nu se mai folosește", () => {
  assert.equal(PASTRARE_MS, 3 * ZI);
  assert.equal(proaspat(acum - ZI, acum), true);
  assert.equal(proaspat(acum - 3 * ZI + 1000, acum), true);
  assert.equal(proaspat(acum - 3 * ZI, acum), false);
});

test("La curățenie pleacă fragmentele vechi și ale ședințelor care nu mai sunt în curs", () => {
  const lista = [inreg("s1|V1", acum - ZI), inreg("s1|V2", acum - 4 * ZI), inreg("s2|V1", acum - ZI), inreg("s3|V1", acum)];
  // s1 e live, s3 în ciornă; s2 a fost finalizată sau ștearsă, ori e a altui cont din același browser
  assert.deepEqual(deSters(lista, acum, (sid) => sid === "s1" || sid === "s3"), ["s1|V2", "s2|V1"]);
});

test("Fără lista ședințelor în curs pleacă doar fragmentele vechi", () => {
  assert.deepEqual(deSters([inreg("s1|V1", acum - ZI), inreg("s2|V1", acum - 5 * ZI)], acum), ["s2|V1"]);
});

// Ultimul în fișier: după ieșirea din cont, pagina nu mai folosește baza până la încărcarea următoare.
test("După ieșirea din cont nimic nu mai deschide baza de voci, deci nici nu o recreează", async () => {
  const g = globalThis as unknown as { indexedDB?: unknown };
  const vechi = g.indexedDB;
  const deschideri: string[] = [];
  g.indexedDB = {
    // o deschidere nu se termină niciodată: contează doar dacă se cere
    open: (nume: string) => (deschideri.push(nume), {}),
    deleteDatabase: () => {
      const r: { onsuccess?: () => void } = {};
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  };
  try {
    await stergeToateVocile();
    // ce se termină după ieșire: o ștergere de ședință, o replică încheiată, o reîncărcare a băncii, lista
    void stergeVoci("s1");
    void depozitVoci.scrie("s1", { cod: "V1", bucati: [], actualizat: 0 }).catch(() => {});
    void depozitVoci.citeste("s1").catch(() => {});
    void curataVoci(() => true);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(deschideri, []);
  } finally {
    g.indexedDB = vechi;
  }
});
