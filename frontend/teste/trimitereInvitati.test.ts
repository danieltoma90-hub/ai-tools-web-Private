// Când trimite laptopul gazdei firele invitaților (lib/asistent/trimitereInvitati.ts): cât sunt invitați
// conectați, orice schimbare pleacă la primul pas liber; altfel doar semnul de viață, la intervalul lui.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { acelasiDeschis, deTrimis } from "../lib/asistent/trimitereInvitati.ts";

const baza = { acum: 10_000, ultima: 10_000, inZbor: false, cerute: 1, schimbat: false, conectati: 1, esec: 0 };
const dupa = (ms: number, x: Partial<typeof baza> = {}) => deTrimis({ ...baza, ...x, acum: baza.ultima + ms });

test("cu invitați conectați, o schimbare pleacă după 250 ms de la trimiterea dinainte, nu mai devreme", () => {
  assert.equal(dupa(240, { schimbat: true }), false);
  assert.equal(dupa(250, { schimbat: true }), true);
});

test("fără schimbări, doar semnul de viață: la 800 ms cu invitați, la 3 s fără", () => {
  assert.equal(dupa(790), false);
  assert.equal(dupa(800), true);
  assert.equal(dupa(2990, { cerute: 0, conectati: 0 }), false);
  assert.equal(dupa(3000, { cerute: 0, conectati: 0 }), true);
});

test("fără invitați conectați, o schimbare nu grăbește trimiterea", () => {
  assert.equal(dupa(1000, { cerute: 0, conectati: 0, schimbat: true }), false);
});

test("cât o trimitere e în drum, nu pleacă alta", () => {
  assert.equal(dupa(5000, { inZbor: true, schimbat: true }), false);
});

test("cu mulți invitați conectați, schimbările pleacă mai rar, să nu încarce serverul", () => {
  assert.equal(dupa(250, { schimbat: true, conectati: 6 }), false);
  assert.equal(dupa(750, { schimbat: true, conectati: 6 }), true);
  assert.equal(dupa(250, { schimbat: true, conectati: 5 }), true);
});

test("după o trimitere căzută, 2 s doar semnul de viață, ca să nu bată un server căzut", () => {
  assert.equal(dupa(300, { schimbat: true, esec: baza.ultima }), false);
  assert.equal(dupa(800, { schimbat: true, esec: baza.ultima }), true); // semnul de viață merge
  assert.equal(dupa(300, { schimbat: true, esec: baza.ultima - 2000 }), true);
});

test("fraza deschisă e aceeași doar cu același text, aceeași traducere și aceeași limbă", () => {
  const d = { text: "Începem", trad: "Başlıyoruz", limba: "ro" };
  assert.equal(acelasiDeschis(null, null), true);
  assert.equal(acelasiDeschis(d, { ...d }), true);
  assert.equal(acelasiDeschis(d, null), false);
  assert.equal(acelasiDeschis(null, d), false);
  assert.equal(acelasiDeschis(d, { ...d, text: "Începem cu" }), false);
  assert.equal(acelasiDeschis(d, { ...d, trad: "Başlıyoruz," }), false);
  assert.equal(acelasiDeschis(d, { ...d, limba: "tr" }), false);
});
