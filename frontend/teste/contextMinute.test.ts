// Minutele de bifat pentru context (lib/asistent/contextMinute.ts): ce se vede cu și fără ceilalți
// parteneri, bifa unui document (fără dubluri, până la limită), „Bifează toate”, rezultatele căutării
// care nu repetă lista de minute și textul scurt despre context din ședință.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  bifeazaToate,
  comutaDoc,
  descriereContext,
  gasiteAfisate,
  MAX_DOCUMENTE_CONTEXT,
  minuteVizibile,
  motiveSesiuni,
} from "../lib/asistent/contextMinute.ts";
import type { DocContext } from "../lib/asistent/tipuri.ts";

function sesiune(id: string, acelasi = true, minute = 1): DocContext {
  return { id: `ses:${id}`, tip: "minută (asistent)", sursa: "sesiune", cale: id, nume: `2026-11-0${id} · ${id}`, acelasi_partener: acelasi, minute };
}

function fisier(id: string): DocContext {
  return { id: `up:${id}`, tip: "încărcat", sursa: "incarcat", cale: `x/context/${id}`, nume: id };
}

test("fără ceilalți parteneri se văd doar minutele cu partenerul ședinței, în ordinea de la server", () => {
  const lista = [sesiune("3"), sesiune("2"), sesiune("9", false)];
  assert.deepEqual(minuteVizibile(lista, false).map((d) => d.cale), ["3", "2"]);
  assert.deepEqual(minuteVizibile(lista, true).map((d) => d.cale), ["3", "2", "9"]);
});

test("bifa adaugă documentul o singură dată, la coadă, iar debifa îl scoate", () => {
  const a = sesiune("1");
  const b = fisier("oferta.pdf");
  let alese = comutaDoc([], a, true);
  alese = comutaDoc(alese, b, true);
  alese = comutaDoc(alese, a, true);
  assert.deepEqual(alese.map((d) => d.id), ["up:oferta.pdf", "ses:1"]);
  assert.deepEqual(comutaDoc(alese, a, false).map((d) => d.id), ["up:oferta.pdf"]);
});

test("peste limită bifa nu mai adaugă nimic și întoarce aceeași listă", () => {
  const pline = Array.from({ length: MAX_DOCUMENTE_CONTEXT }, (_, i) => fisier(`f${i}`));
  assert.equal(comutaDoc(pline, sesiune("1"), true), pline);
  assert.equal(comutaDoc(pline, pline[0], false).length, MAX_DOCUMENTE_CONTEXT - 1);
});

test("„Bifează toate” păstrează ce era bifat și adaugă restul, până la limită", () => {
  const alese = [fisier("oferta.pdf"), sesiune("2")];
  const toate = bifeazaToate(alese, [sesiune("3"), sesiune("2"), sesiune("1")]);
  assert.deepEqual(toate.map((d) => d.id), ["up:oferta.pdf", "ses:2", "ses:3", "ses:1"]);
  const multe = Array.from({ length: 40 }, (_, i) => sesiune(String(i)));
  assert.equal(bifeazaToate([], multe).length, MAX_DOCUMENTE_CONTEXT);
});

test("căutarea nu repetă ședințele din lista de minute, iar motivul lor trece în listă", () => {
  const minute = [sesiune("1"), sesiune("2")];
  const gasite = [
    { ...sesiune("1"), motiv: "vorbește despre: aprobare" },
    { ...sesiune("7"), motiv: "ședință anterioară" },
    { ...fisier("Minuta_Teams.docx"), sursa: "repository" as const, motiv: "numele partenerului" },
  ];
  assert.deepEqual(gasiteAfisate(gasite, minute).map((d) => d.id), ["ses:7", "up:Minuta_Teams.docx"]);
  assert.equal(motiveSesiuni(gasite).get("ses:1"), "vorbește despre: aprobare");
  assert.equal(motiveSesiuni(gasite).has("up:Minuta_Teams.docx"), false);
  assert.deepEqual(gasiteAfisate(gasite, null).map((d) => d.id), ["ses:1", "ses:7", "up:Minuta_Teams.docx"]);
});

test("textul despre context numără minutele anterioare și documentele, cu acordul în română", () => {
  assert.equal(descriereContext([]), "");
  assert.equal(descriereContext([sesiune("1")]), "o minută anterioară");
  assert.equal(descriereContext([sesiune("1"), sesiune("2"), fisier("a")]), "2 minute anterioare și un document");
  assert.equal(descriereContext([fisier("a"), fisier("b")]), "2 documente");
  const multe = Array.from({ length: 21 }, (_, i) => sesiune(String(i)));
  assert.equal(descriereContext(multe), "21 de minute anterioare");
});
