// Corpul cererii de la închiderea paginii (lib/asistent/plecare.ts): pleacă cu `keepalive`, iar
// browserul primește cel mult 64 KB pe astfel de cereri.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { KEEPALIVE_MAX, corpPlecare, type LotPlecare } from "../lib/asistent/plecare.ts";
import type { Segment } from "../lib/asistent/tipuri.ts";

const octeti = (t: string) => new TextEncoder().encode(t).length;

function fraza(n: number, text: string): Segment {
  return { n, v: "V1", start: n * 1000, end: n * 1000 + 900, limba: "tr", text, sursa: "online", subiect: "" } as Segment;
}

function lot(segmente: Segment[], evenimente: LotPlecare["evenimente"] = []): LotPlecare {
  return { timp_ms: 90_000, segmente, evenimente, soniox_s: { live: 90, traducere: 90, invitati: 0 } };
}

test("un lot mic pleacă întreg", () => {
  const l = lot([fraza(1, "Merhaba."), fraza(2, "Bütçe onaylandı.")], [{ id: "e1", tip: "nume", cod: "V1", nume: "Ayşe" }]);
  assert.deepEqual(JSON.parse(corpPlecare(l)), l);
});

test("un lot prea mare păstrează frazele cele mai vechi, în ordine, sub limită", () => {
  // diacriticele turcești au câte 2 octeți: limita se măsoară în octeți, nu în caractere
  const lung = "şğüöçıİ ".repeat(250);
  const segmente = Array.from({ length: 60 }, (_, i) => fraza(i + 1, lung));
  const corp = corpPlecare(lot(segmente));
  assert.ok(octeti(corp) <= KEEPALIVE_MAX, `${octeti(corp)} octeți`);
  const trimis = JSON.parse(corp) as LotPlecare;
  assert.ok(trimis.segmente.length > 0 && trimis.segmente.length < 60, `${trimis.segmente.length} fraze`);
  assert.deepEqual(
    trimis.segmente.map((s) => s.n),
    Array.from({ length: trimis.segmente.length }, (_, i) => i + 1),
    "de la prima, fără goluri"
  );
  assert.equal(trimis.timp_ms, 90_000);
});

test("o frază care nu mai încape oprește lotul acolo: cele mici de după nu sar peste ea", () => {
  const segmente = [fraza(1, "Merhaba."), fraza(2, "ş".repeat(40_000)), fraza(3, "Tamam."), fraza(4, "Devam.")];
  const trimis = JSON.parse(corpPlecare(lot(segmente))) as LotPlecare;
  assert.deepEqual(trimis.segmente.map((s) => s.n), [1]);
});

test("evenimente care nu încap nici singure rămân pe dinafară; ciorna pleacă oricum", () => {
  const mare = Array.from({ length: 400 }, (_, i) => ({ id: `e${i}`, tip: "minuta_adauga", text: "x".repeat(300) }));
  const corp = corpPlecare(lot([fraza(1, "Merhaba.")], mare));
  assert.ok(octeti(corp) <= KEEPALIVE_MAX);
  const trimis = JSON.parse(corp) as LotPlecare;
  assert.deepEqual(trimis.evenimente, []);
  assert.deepEqual(trimis.segmente.map((s) => s.n), [1]);
});
