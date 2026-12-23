// Orele din pagină: serverul le salvează în UTC („…+00:00”), pagina le arată în ora locală.
// Rulare: npm test. Fusul orar e fixat aici (ora României), ca rezultatul să nu depindă de mașină.
import test from "node:test";
import assert from "node:assert/strict";
import { dataLocala, dataOraLocala, oraLocala } from "../lib/asistent/tipuri.ts";

process.env.TZ = "Europe/Bucharest";

test("ora acordului se arată în ora României, nu în UTC", () => {
  assert.equal(oraLocala("2026-12-22T17:33:05+00:00"), "19:33");
});

test("vara, ora României e UTC+3", () => {
  assert.equal(oraLocala("2026-07-01T10:00:00+00:00"), "13:00");
});

test("după miezul nopții local, data e ziua următoare", () => {
  assert.equal(dataLocala("2026-12-22T23:30:00+00:00"), "2026-12-23");
});

test("lista ședințelor: data și ora locale, în formatul de până acum", () => {
  assert.equal(dataOraLocala("2026-12-22T17:33:05+00:00"), "2026-12-22 19:33");
});

test("fără oră sau cu o oră de necitit: liniuță", () => {
  assert.equal(oraLocala(""), "—");
  assert.equal(dataLocala(undefined), "—");
  assert.equal(dataOraLocala("nu e o dată"), "—");
});
