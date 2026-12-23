// Cele două coloane ale invitatului la traducerea live (lib/asistent/limbiInvitat.ts): ce limbă primește
// a doua coloană când o deschide și cum se schimbă limbile între coloane, ca niciodată amândouă să nu
// arate aceeași limbă.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { aDouaLimba, alegeInColoana, limbiCerute } from "../lib/asistent/limbiInvitat.ts";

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
