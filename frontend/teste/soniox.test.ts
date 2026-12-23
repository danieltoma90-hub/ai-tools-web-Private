// Fluxul spre Soniox (lib/asistent/soniox.ts), pe un WebSocket simulat: ce ajunge în pagină din
// mesajele lui Soniox la oprire și cât timp două conexiuni se suprapun.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { FluxTranscriere, type CheieSoniox } from "../lib/asistent/soniox.ts";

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
