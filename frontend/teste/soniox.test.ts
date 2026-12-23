// Fluxul spre Soniox (lib/asistent/soniox.ts), pe un WebSocket simulat: ce ajunge în pagină din
// mesajele lui Soniox la oprire și cât timp două conexiuni se suprapun.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { FluxTranscriere, type CheieSoniox } from "../lib/asistent/soniox.ts";
import type { ContextFlux, LegaturaFlux } from "../lib/asistent/recunoastere.ts";

class WsFals {
  static OPEN = 1;
  static CLOSED = 3;
  static toate: WsFals[] = [];
  readyState = 0;
  binaryType = "";
  trimise: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private ascultatori: (() => void)[] = [];
  constructor(readonly url: string) {
    WsFals.toate.push(this);
    queueMicrotask(() => {
      this.readyState = WsFals.OPEN;
      this.onopen?.();
    });
  }
  send(d: unknown) {
    this.trimise.push(d);
  }
  close() {
    if (this.readyState === WsFals.CLOSED) return;
    this.readyState = WsFals.CLOSED;
    this.onclose?.();
    for (const f of this.ascultatori) f();
  }
  addEventListener(tip: string, f: () => void) {
    if (tip === "close") this.ascultatori.push(f);
  }
  /** Un mesaj de la Soniox. */
  primeste(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = WsFals;

const CHEIE: CheieSoniox = { api_key: "k", ws_url: "wss://soniox.simulat", model: "stt-rt-v6", config: {} };
const liniste = async () => {
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
};

function flux(timp = () => 0, acum?: () => number) {
  const tokeni: string[] = [];
  const traduceri: string[] = [];
  const f = new FluxTranscriere({
    cheie: async () => CHEIE,
    timp,
    acum,
    codNou: () => "V1",
    onToken: (t) => tokeni.push(t.text),
    onTraducere: (text) => traduceri.push(text),
    onProvizoriu: () => {},
    onStare: () => {},
  });
  return { f, tokeni, traduceri };
}

const cuvant = (text: string, ms: number) => ({ text, start_ms: ms, end_ms: ms + 300, is_final: true, speaker: "1", language: "tr" });
const traducere = (text: string) => ({ text, translation_status: "translation", source_language: "tr" });
/** Secundele, fără zgomotul adunărilor de câte 0,1. */
const sec = (x: number) => Math.round(x * 1000) / 1000;

test("În pauză fluxul rămâne deschis și Soniox îl taxează: secundele live cresc cu pauza, cele de traducere nu", async (t) => {
  WsFals.toate = [];
  let ceas = 0;
  const { f } = flux(() => 0, () => ceas);
  // și când o verificare pică: fluxul pornit ține un ceas de întreținere care n-ar lăsa proba să se încheie
  t.after(() => {
    for (const w of WsFals.toate) w.close();
    return f.opreste();
  });
  await f.porneste({ language_hints: ["tr"], translation: { type: "one_way", target_language: "ro" } });
  await liniste();
  for (let i = 0; i < 10; i++) f.trimite(new Int16Array(1600), i * 100); // o secundă de sunet
  assert.equal(sec(f.secundeLive), 1);
  assert.equal(sec(f.secundeTraducere), 1);
  void f.pauza(true);
  ceas += 60_000;
  assert.equal(sec(f.secundeLive), 61, "minutul de pauză se plătește, chiar înainte de reluare");
  assert.equal(sec(f.secundeTraducere), 1, "în pauză nu se traduce nimic");
  await f.pauza(false);
  ceas += 60_000; // după reluare se plătește sunetul trimis, nu ceasul
  assert.equal(sec(f.secundeLive), 61);
  void f.pauza(true);
  ceas += 30_000;
  const gata = f.opreste();
  WsFals.toate[0].primeste({ finished: true });
  await gata;
  ceas += 60_000;
  assert.equal(sec(f.secundeLive), 91, "pauza în curs la oprire se numără până la oprire, apoi nimic");
  assert.equal(sec(f.secundeTraducere), 1);
});

test("La oprire, ultimele cuvinte și traducerea lor, trimise de Soniox la sfârșitul fluxului, ajung în pagină", async () => {
  WsFals.toate = [];
  const { f, tokeni, traduceri } = flux();
  await f.porneste({ language_hints: ["tr"] });
  await liniste();
  const ws = WsFals.toate[0];
  const gata = f.opreste();
  assert.ok(ws.trimise.includes(""), "pagina anunță sfârșitul sunetului");
  // Soniox încheie vorbirea primită: ultimul cuvânt devine final, cu traducerea lui, apoi „finished”
  ws.primeste({ tokens: [cuvant(" ediyor", 0), traducere(" Fraza tradusă.")], finished: true });
  await gata;
  assert.deepEqual(tokeni, [" ediyor"]);
  assert.deepEqual(traduceri, [" Fraza tradusă."]);
});

test("Cât două conexiuni se suprapun (schimbarea limbii), traduce doar cea nouă, și la oprire la fel", async () => {
  WsFals.toate = [];
  const { f, traduceri } = flux();
  await f.porneste({ language_hints: ["tr"] });
  await liniste();
  await f.schimba({ language_hints: ["en", "tr"] });
  await liniste();
  const [vechi, nou] = WsFals.toate;
  vechi.primeste({ tokens: [traducere(" dublură veche")] });
  nou.primeste({ tokens: [traducere(" de la cea nouă")] });
  const gata = f.opreste();
  vechi.primeste({ tokens: [traducere(" dublură veche la oprire")], finished: true });
  nou.primeste({ tokens: [traducere(" ultima, de la cea nouă")], finished: true });
  await gata;
  assert.deepEqual(traduceri, [" de la cea nouă", " ultima, de la cea nouă"]);
});

// ── legătura cu recunoașterea vorbitorilor (recunoastere.ts) ────────────────

/** Fluxul cu o recunoaștere care doar notează ce primește; codurile noi vin pe rând: V1, V2… */
function fluxCuRecunoastere() {
  const apeluri: string[] = [];
  let ctx: ContextFlux | null = null;
  const rec: LegaturaFlux = {
    leaga: (c) => {
      ctx = c;
      apeluri.push("leaga");
    },
    pcm: (_pcm, ms) => apeluri.push(`pcm ${ms}`),
    token: (cod, start, end) => apeluri.push(`token ${cod} ${start}-${end}`),
    codNou: (cod) => apeluri.push(`nou ${cod}`),
    inchide: () => apeluri.push("inchide"),
    opreste: () => apeluri.push("opreste"),
  };
  let n = 0;
  const ceas = { t: 0 };
  const f = new FluxTranscriere({
    cheie: async () => CHEIE,
    timp: () => ceas.t,
    codNou: () => `V${++n}`,
    onToken: () => {},
    onTraducere: () => {},
    onProvizoriu: () => {},
    onStare: () => {},
    recunoastere: rec,
  });
  const context = () => {
    if (!ctx) throw new Error("recunoașterea nu s-a legat de flux");
    return ctx;
  };
  return { f, apeluri, context, ceas, faraSunet: () => apeluri.filter((a) => !a.startsWith("pcm ")) };
}

test("Recunoașterea primește sunetul, tokenii finali și codurile noi; un cod legat prin voturi nu e nou", async (t) => {
  WsFals.toate = [];
  const { f, apeluri, context, ceas, faraSunet } = fluxCuRecunoastere();
  t.after(() => {
    for (const w of WsFals.toate) w.close();
    return f.opreste();
  });
  const config = { language_hints: ["tr"], translation: { type: "one_way", target_language: "ro" } };
  await f.porneste(config);
  await liniste();
  assert.deepEqual(apeluri, ["leaga"]);
  assert.deepEqual(context().config(), config, "configurația fluxului de acum; traducerea o scoate recunoașterea");
  for (let i = 0; i < 50; i++) f.trimite(new Int16Array(1600), i * 100);
  const [vechi] = WsFals.toate;
  vechi.primeste({
    tokens: [
      cuvant(" merhaba", 0),
      { ...cuvant(" evet", 2000), speaker: "2" },
      { text: "<end>", is_final: true, speaker: "2", start_ms: 2300, end_ms: 2360 },
      traducere(" bună"),
      { text: " provizoriu", start_ms: 2600, is_final: false, speaker: "2" },
    ],
  });
  assert.deepEqual(context().active(), ["V1", "V2"]);
  // schimbarea limbii: conexiune nouă peste cea veche; vorbitorul ei „A” se leagă de V1 prin voturi
  ceas.t = 5000;
  await f.schimba({ language_hints: ["en", "tr"] });
  await liniste();
  for (let i = 50; i < 100; i++) f.trimite(new Int16Array(1600), i * 100);
  const nou = WsFals.toate[1];
  vechi.primeste({ tokens: [cuvant(" tamam", 6000)] });
  nou.primeste({
    tokens: [
      { ...cuvant(" okay", 1000), speaker: "A" }, // 6000 în ședință: vot pentru V1
      { ...cuvant(" yes", 4000), speaker: "A" },
      { ...cuvant(" no", 4500), speaker: "B" },
    ],
  });
  assert.deepEqual(faraSunet(), [
    "leaga",
    "nou V1",
    "token V1 0-300",
    "nou V2",
    "token V2 2000-2300",
    "token V1 6000-6300",
    "token V1 9000-9300",
    "nou V3",
    "token V3 9500-9800",
  ]);
  assert.deepEqual(context().active(), ["V1", "V3"], "codurile conexiunii principale de acum");
  assert.equal(apeluri.filter((a) => a.startsWith("pcm ")).length, 100);
  void f.pauza(true);
  f.trimite(new Int16Array(1600), 10_000);
  assert.ok(!apeluri.includes("pcm 10000"), "în pauză nu pleacă sunet, nici spre bancă");
});

test("Recunoașterea: replica se închide la pauză, după „<fin>”; la oprire se oprește întâi, iar secundele ei se plătesc ca live", async (t) => {
  WsFals.toate = [];
  const { f, apeluri, context, ceas, faraSunet } = fluxCuRecunoastere();
  // și când o verificare pică: ceasul de întreținere al fluxului n-ar lăsa proba să se încheie
  t.after(() => {
    for (const w of WsFals.toate) w.close();
    return f.opreste();
  });
  await f.porneste({ language_hints: ["tr"] });
  await liniste();
  for (let i = 0; i < 10; i++) f.trimite(new Int16Array(1600), i * 100);
  context().platit(20);
  assert.equal(sec(f.secundeLive), 21, "fluxurile scurte ale recunoașterii intră în secundele live");
  const ws = WsFals.toate[0];
  ceas.t = 1000; // ora ședinței merge odată cu sunetul
  const p = f.pauza(true);
  assert.ok(!apeluri.includes("inchide"), "ultimele cuvinte vin abia după „finalize”");
  ws.primeste({ tokens: [cuvant(" son", 900), { text: "<fin>", is_final: true }] });
  await p;
  assert.deepEqual(faraSunet().slice(-3), ["nou V1", "token V1 900-1200", "inchide"]);
  await f.pauza(false);
  apeluri.length = 0;
  const gata = f.opreste();
  assert.deepEqual(apeluri, ["opreste"], "recunoașterea se oprește înainte ca fluxul să-și lase secundele");
  ws.primeste({ tokens: [cuvant(" bitti", 1000)], finished: true });
  await gata;
  assert.deepEqual(apeluri, ["opreste", "token V1 1000-1300", "inchide"], "replica de la oprire intră în bancă");
});

test("Fără rețea, transcrierea nu renunță: se reconectează singură când revine conexiunea, oricât ar fi lipsit", async (t) => {
  WsFals.toate = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stari: string[] = [];
  let faraRetea = false;
  const f = new FluxTranscriere({
    cheie: async () => {
      if (faraRetea) throw new TypeError("Failed to fetch");
      return CHEIE;
    },
    timp: () => 0,
    codNou: () => "V1",
    onToken: () => {},
    onTraducere: () => {},
    onProvizoriu: () => {},
    onStare: (s) => stari.push(s),
  });
  t.after(() => {
    for (const w of WsFals.toate) w.close();
    return f.opreste();
  });
  await f.porneste({});
  await liniste();
  assert.equal(stari.at(-1), "live");
  // rețeaua cade: conexiunea se închide, iar cheia nu mai vine; trec 3 minute
  faraRetea = true;
  WsFals.toate[0].close();
  for (let s = 0; s < 180; s++) {
    t.mock.timers.tick(1000);
    await liniste();
  }
  assert.ok(!stari.includes("eroare"), `fără rețea fluxul așteaptă, nu cade în „eroare” (${stari.join(" ")})`);
  assert.equal(stari.at(-1), "reconectare");
  // rețeaua revine: în cel mult 10 s, o conexiune nouă și „live”
  faraRetea = false;
  for (let s = 0; s < 10; s++) {
    t.mock.timers.tick(1000);
    await liniste();
  }
  assert.equal(stari.at(-1), "live");
  assert.equal(WsFals.toate.filter((w) => w.readyState === WsFals.OPEN).length, 1);
});
