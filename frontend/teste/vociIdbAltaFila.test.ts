// Ieșirea din cont într-o filă, cu ședința live deschisă în alta (lib/asistent/vociIdb.ts): fila A șterge
// baza de voci, iar fila B, care o ținea deschisă, nu trebuie s-o recreeze cu o replică încheiată după
// ieșire. În fișier separat: `node --test` rulează fiecare fișier în procesul lui, deci modulul pornește
// aici cu starea curată (vociIdb.test.ts îl lasă „stins”).
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { curataVoci, depozitVoci, stergeVoci } from "../lib/asistent/vociIdb.ts";

test("Când altă filă iese din cont și șterge baza, fila asta n-o mai redeschide, deci nici nu o recreează", async () => {
  const g = globalThis as unknown as { indexedDB?: unknown };
  const vechi = g.indexedDB;
  const deschideri: string[] = [];
  // conexiunea filei B; fără tranzacții, deci curățenia de la prima deschidere eșuează în tăcere
  const db: { onversionchange: ((e: { oldVersion: number; newVersion: number | null }) => void) | null; close: () => void; transaction: () => never } = {
    onversionchange: null,
    close: () => {},
    transaction: () => {
      throw new Error("fără tranzacții în test");
    },
  };
  g.indexedDB = {
    open: (nume: string) => {
      deschideri.push(nume);
      const r: { result: unknown; onsuccess?: () => void } = { result: db };
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  };
  try {
    // fila B deschide baza (ședința live își citește banca de voci)
    await curataVoci(() => true);
    assert.equal(deschideri.length, 1);
    assert.equal(typeof db.onversionchange, "function");
    // fila A iese din cont: deleteDatabase ajunge aici ca versionchange cu newVersion null
    db.onversionchange?.({ oldVersion: 1, newVersion: null });
    deschideri.length = 0;
    // ce mai face fila B după ieșire, cât ședința ei merge mai departe: o replică, o citire, o ștergere, lista
    void depozitVoci.scrie("s1", { cod: "V1", bucati: [], actualizat: 0 }).catch(() => {});
    void depozitVoci.citeste("s1").catch(() => {});
    void stergeVoci("s1");
    void curataVoci(() => true);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(deschideri, []);
  } finally {
    g.indexedDB = vechi;
  }
});
