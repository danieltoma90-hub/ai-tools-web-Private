// Bucățile de înregistrare păstrate pe disc până urcă (lib/asistent/bucatiIdb.ts): ordinea în care se
// citesc, care sunt „rămase” (de la o pagină de dinainte, nu în lucru în pagina de acum), ce pleacă la
// curățenia din listă, că un browser fără bucăți nu primește o bază goală și că, după ieșirea din cont,
// nimic nu mai deschide baza. IndexedDB-ul adevărat se verifică în proba din Chrome.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  bucatiRamase,
  cheieBucata,
  curataBucati,
  deschiseDin,
  deStersBucati,
  INSTANTA,
  paginiDeschise,
  PASTRARE_BUCATI_MS,
  pastreazaBucata,
  proaspata,
  ramaseDin,
  stergeBucati,
  stergeToateBucatile,
  uitaBucata,
} from "../lib/asistent/bucatiIdb.ts";

const NUME = "asistent-minuta-inregistrare";
const ZI = 24 * 3600_000;
const pe = (sid: string, r: number, parte: number, instanta: string, salvat = Date.now()) => ({
  cheie: cheieBucata(sid, r, parte),
  sid,
  r,
  parte,
  start_ms: (r - 1) * 60_000,
  bucata: new Blob([`${r}-${parte}`]),
  fila: "A",
  instanta,
  salvat,
});

test("O bucată rămasă pe calculator mai urcă 7 zile de la înregistrare, apoi nu mai e păstrată", () => {
  const acum = Date.UTC(2026, 11, 23, 12);
  assert.equal(PASTRARE_BUCATI_MS, 7 * ZI);
  assert.equal(proaspata(acum - 6 * ZI, acum), true);
  assert.equal(proaspata(acum - 7 * ZI + 1, acum), true);
  assert.equal(proaspata(acum - 7 * ZI, acum), false);
  assert.equal(proaspata(acum - 30 * ZI, acum), false);
});

test("Bucățile mai vechi de 7 zile nu mai sunt rămase de urcat, chiar dacă pagina lor s-a închis", () => {
  const acum = Date.UTC(2026, 11, 23, 12);
  const lista = [pe("s1", 1, 0, "veche", acum - 8 * ZI), pe("s1", 1, 1, "veche", acum - 6 * ZI), pe("s1", 2, 0, "veche", acum - ZI)];
  assert.deepEqual(
    ramaseDin(lista, new Set([INSTANTA]), acum).map((x) => [x.r, x.parte]),
    [
      [1, 1],
      [2, 0],
    ]
  );
});

test("Cheile țin bucățile unei ședințe la un loc, în ordinea înregistrării", () => {
  assert.ok(cheieBucata("s1", 1, 2) < cheieBucata("s1", 1, 10), "partea 10 după partea 2");
  assert.ok(cheieBucata("s1", 1, 99_999) < cheieBucata("s1", 2, 0), "rularea 2 după toată rularea 1");
  assert.ok(cheieBucata("s1", 99, 0).startsWith("s1|"));
  assert.ok(!cheieBucata("s10", 1, 0).startsWith("s1|"), "ședința s10 nu intră între bucățile lui s1");
});

test("Rămase sunt doar bucățile paginilor închise (ale paginilor încă deschise sunt în lucru), în ordinea înregistrării", () => {
  const lista = [
    pe("s1", 2, 0, "veche"),
    pe("s1", 1, 1, INSTANTA),
    pe("s1", 1, 3, "veche"),
    pe("s1", 1, 2, "inchisa"),
    pe("s1", 3, 0, "deschisa"),
  ];
  const ramase = ramaseDin(lista, new Set([INSTANTA, "deschisa"]));
  assert.deepEqual(
    ramase.map((x) => [x.r, x.parte, x.start_ms, x.fila]),
    [
      [1, 2, 0, "A"],
      [1, 3, 0, "A"],
      [2, 0, 60_000, "A"],
    ]
  );
  assert.deepEqual(Object.keys(ramase[0]).sort(), ["bucata", "fila", "parte", "r", "start_ms"], "fără câmpurile de pe disc");
});

test("Paginile deschise sunt pagina de acum și cele care își țin încuietoarea în browser", () => {
  assert.deepEqual([...deschiseDin([])], [INSTANTA]);
  assert.deepEqual(
    [...deschiseDin(["asistent-minuta-pagina:x1", "alta-incuietoare", undefined, "asistent-minuta-pagina:x2"])].sort(),
    [INSTANTA, "x1", "x2"].sort()
  );
});

test("Citirea bucăților rămase lasă deoparte ce ține încă o filă deschisă (după încuietorile din browser)", async () => {
  const g = globalThis as unknown as { navigator?: unknown };
  const vechi = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks: { query: async () => ({ held: [{ name: "asistent-minuta-pagina:fila-vie" }], pending: [] }) } },
  });
  try {
    assert.deepEqual([...(await paginiDeschise())].sort(), [INSTANTA, "fila-vie"].sort());
  } finally {
    if (vechi) Object.defineProperty(globalThis, "navigator", vechi);
    else delete g.navigator;
  }
});

test("Fără încuietori în browser (sau cu o întrebare care nu răspunde), deschisă e doar pagina de acum", async () => {
  const g = globalThis as unknown as { navigator?: unknown };
  const vechi = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    assert.deepEqual([...(await paginiDeschise())], [INSTANTA]);
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { query: () => new Promise(() => {}) } } });
    assert.deepEqual([...(await paginiDeschise(30))], [INSTANTA]);
  } finally {
    if (vechi) Object.defineProperty(globalThis, "navigator", vechi);
    else delete g.navigator;
  }
});

test("La curățenia din listă pleacă bucățile ședințelor care nu mai sunt în curs", () => {
  const chei = [cheieBucata("s1", 1, 0), cheieBucata("s2", 1, 0), cheieBucata("s3", 2, 4)];
  assert.deepEqual(
    deStersBucati(chei, (sid) => sid === "s1"),
    [cheieBucata("s2", 1, 0), cheieBucata("s3", 2, 4)]
  );
});

test("Un browser care n-a păstrat niciodată bucăți nu primește o bază goală: citirea, ștergerea și curățenia nu o creează", async () => {
  const g = globalThis as unknown as { indexedDB?: unknown };
  const vechi = g.indexedDB;
  const deschideri: string[] = [];
  g.indexedDB = {
    databases: async () => [{ name: "asistent-minuta-voci", version: 1 }],
    open: (nume: string) => (deschideri.push(nume), {}),
  };
  try {
    assert.deepEqual(await bucatiRamase("s1"), []);
    await stergeBucati("s1");
    await curataBucati(() => true);
    assert.deepEqual(deschideri, []);
  } finally {
    g.indexedDB = vechi;
  }
});

// Ultimul în fișier: după ieșirea din cont, pagina nu mai folosește baza până la încărcarea următoare.
test("După ieșirea din cont nimic nu mai deschide baza bucăților, deci nici nu o recreează", async () => {
  const g = globalThis as unknown as { indexedDB?: unknown };
  const vechi = g.indexedDB;
  const deschideri: string[] = [];
  const sterse: string[] = [];
  g.indexedDB = {
    databases: async () => [{ name: NUME, version: 1 }],
    // o deschidere nu se termină niciodată: contează doar dacă se cere
    open: (nume: string) => (deschideri.push(nume), {}),
    deleteDatabase: (nume: string) => {
      sterse.push(nume);
      const r: { onsuccess?: () => void } = {};
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  };
  try {
    await stergeToateBucatile();
    assert.deepEqual(sterse, [NUME]);
    // ce se termină după ieșire: o bucată nouă, una urcată, citirea la deschiderea ședinței, lista
    void pastreazaBucata("s1", { r: 1, parte: 0, start_ms: 0, bucata: new Blob(["x"]), fila: "A" }).catch(() => {});
    void uitaBucata("s1", 1, 0).catch(() => {});
    void bucatiRamase("s1").catch(() => {});
    void stergeBucati("s1");
    void curataBucati(() => true);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(deschideri, []);
  } finally {
    g.indexedDB = vechi;
  }
});
