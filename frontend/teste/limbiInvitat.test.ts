// Cele două coloane ale invitatului la traducerea live (lib/asistent/limbiInvitat.ts): ce limbă primește
// a doua coloană când o deschide și cum se schimbă limbile între coloane, ca niciodată amândouă să nu
// arate aceeași limbă.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { aDouaLimba, alegeInColoana, cuRaspuns, limbiCerute, type DateLimba, type FireLimbi } from "../lib/asistent/limbiInvitat.ts";
import type { LinieFir } from "../lib/asistent/tipuri.ts";

test("a doua coloană: limba de data trecută, dacă diferă de prima", () => {
  assert.equal(aDouaLimba("tr", "ro"), "ro");
  assert.equal(aDouaLimba("en", "tr"), "tr");
});

test("a doua coloană: engleza, apoi turca, când nu e alta salvată sau ar repeta prima", () => {
  assert.equal(aDouaLimba("tr", null), "en");
  assert.equal(aDouaLimba("ro", undefined), "en");
  assert.equal(aDouaLimba("en", null), "tr");
  assert.equal(aDouaLimba("tr", "tr"), "en"); // salvată, dar e chiar prima
  assert.equal(aDouaLimba("en", "en"), "tr");
  assert.equal(aDouaLimba("ro", "de"), "en"); // ce nu e tr, en sau ro nu contează
  assert.equal(aDouaLimba("ro", ""), "en");
});

test("alegerea într-o coloană o schimbă doar pe ea", () => {
  assert.deepEqual(alegeInColoana(["tr", "en"], 0, "ro"), ["ro", "en"]);
  assert.deepEqual(alegeInColoana(["tr", "en"], 1, "ro"), ["tr", "ro"]);
  assert.deepEqual(alegeInColoana(["tr", "en"], 0, "tr"), ["tr", "en"]);
  assert.deepEqual(alegeInColoana(["tr", "en"], 1, "en"), ["tr", "en"]);
});

test("limba celeilalte coloane: coloanele își schimbă limbile între ele", () => {
  assert.deepEqual(alegeInColoana(["tr", "en"], 0, "en"), ["en", "tr"]);
  assert.deepEqual(alegeInColoana(["tr", "en"], 1, "tr"), ["en", "tr"]);
  assert.deepEqual(alegeInColoana(["ro", "tr"], 0, "tr"), ["tr", "ro"]);
});

test("limbile cerute serverului: prima, iar cu două coloane și a doua, în ordinea coloanelor", () => {
  assert.deepEqual(limbiCerute(["tr", "en"], false), ["tr"]);
  assert.deepEqual(limbiCerute(["tr", "en"], true), ["tr", "en"]);
  assert.deepEqual(limbiCerute(["en", "tr"], true), ["en", "tr"]);
});

// ── ce arată coloanele după răspunsul unei limbi ───────────────────────────

const linie = (k: number, text: string): LinieFir => ({ k, ms: k * 1000, text, trad: "", limba: "" });
const coloane = (): FireLimbi => ({
  tr: { linii: [linie(1, "merhaba")], deschis: { text: "devam ediyor", trad: "", limba: "" }, pornita: true },
  en: { linii: [linie(1, "hello")], deschis: { text: "still talking", trad: "", limba: "" }, pornita: true },
});

test("răspunsul unei limbi îi schimbă doar coloana ei; o limbă care nu mai e pe ecran dispare", () => {
  const v = coloane();
  const nou: DateLimba = { linii: [linie(1, "merhaba"), linie(2, "nasılsın")], deschis: null, pornita: true };
  const dupa = cuRaspuns(v, ["tr", "en"], "tr", nou, false);
  assert.equal(dupa.tr, nou);
  assert.equal(dupa.en, v.en); // cealaltă coloană rămâne cum era, cu fraza ei deschisă
  assert.deepEqual(Object.keys(cuRaspuns(v, ["tr"], "tr", nou, false)), ["tr"]);
});

test("la încheiere, fraza deschisă dispare din ambele coloane, iar textul rămâne", () => {
  // răspunsul „încheiată” vine pentru o singură coloană: citirea celeilalte se oprește odată cu el
  const v = coloane();
  const sfarsit: DateLimba = { linii: v.tr!.linii, deschis: null, pornita: false };
  const dupa = cuRaspuns(v, ["tr", "en"], "tr", sfarsit, true);
  assert.equal(dupa.tr?.deschis, null);
  assert.equal(dupa.en?.deschis, null);
  assert.deepEqual(dupa.en?.linii, v.en!.linii);
});
