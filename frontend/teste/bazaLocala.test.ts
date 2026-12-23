// Baza IndexedDB comună a modulului (lib/asistent/bazaLocala.ts): o deschidere sau o întrebare care nu se
// mai termină (s-a întâmplat în unele browsere) nu ține pagina pe loc. IndexedDB-ul adevărat se verifică
// în proba din Chrome.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { BazaLocala } from "../lib/asistent/bazaLocala.ts";

type CerereFalsa = { result?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };

async function cuIndexedDB(fals: unknown, fn: () => Promise<void>): Promise<void> {
  const g = globalThis as unknown as { indexedDB?: unknown };
  const vechi = g.indexedDB;
  g.indexedDB = fals;
  try {
    await fn();
  } finally {
    g.indexedDB = vechi;
  }
}

/** Un IndexedDB ale cărui deschideri nu se termină singure: testul hotărăște ce se întâmplă cu ele. */
function deschideriAgatate() {
  const cereri: CerereFalsa[] = [];
  return {
    cereri,
    fals: {
      databases: async () => [],
      open: () => {
        const c: CerereFalsa = {};
        cereri.push(c);
        return c;
      },
    },
  };
}

test("O deschidere care nu se mai termină eșuează după termen, iar cererea următoare o încearcă din nou", async () => {
  const { cereri, fals } = deschideriAgatate();
  await cuIndexedDB(fals, async () => {
    const b = new BazaLocala("proba", () => {}, undefined, 30);
    await assert.rejects(b.baza(), /nu răspunde/);
    await assert.rejects(b.baza(), /nu răspunde/);
    assert.equal(cereri.length, 2);
  });
});

test("O deschidere care se termină abia după termen își închide conexiunea", async () => {
  const { cereri, fals } = deschideriAgatate();
  await cuIndexedDB(fals, async () => {
    const b = new BazaLocala("proba", () => {}, undefined, 30);
    await assert.rejects(b.baza());
    let inchise = 0;
    cereri[0].result = { close: () => inchise++ };
    cereri[0].onsuccess?.();
    assert.equal(inchise, 1);
  });
});

test("O deschidere la timp nu e închisă de termen", async () => {
  const { cereri, fals } = deschideriAgatate();
  await cuIndexedDB(fals, async () => {
    const b = new BazaLocala("proba", () => {}, undefined, 30);
    const p = b.baza();
    let inchise = 0;
    const db = { close: () => inchise++ };
    cereri[0].result = db;
    cereri[0].onsuccess?.();
    assert.equal(await p, db);
    await new Promise((ok) => setTimeout(ok, 60));
    assert.equal(inchise, 0);
    assert.equal(await b.baza(), db, "aceeași conexiune, fără o deschidere nouă");
    assert.equal(cereri.length, 1);
  });
});

test("Întrebarea dacă baza există nu așteaptă la nesfârșit: fără răspuns, se socotește că nu există", async () => {
  await cuIndexedDB({ databases: () => new Promise(() => {}), open: () => ({}) }, async () => {
    const b = new BazaLocala("proba", () => {}, undefined, 30);
    assert.equal(await b.exista(), false);
  });
});

test("Întrebarea dacă baza există găsește baza după nume", async () => {
  await cuIndexedDB({ databases: async () => [{ name: "alta" }, { name: "proba" }], open: () => ({}) }, async () => {
    assert.equal(await new BazaLocala("proba", () => {}, undefined, 30).exista(), true);
    assert.equal(await new BazaLocala("lipsa", () => {}, undefined, 30).exista(), false);
  });
});
