// Recunoașterea vorbitorilor după o continuare (lib/asistent/recunoastere.ts): fragmentele vechi și
// vocea nouă pe un flux separat, în ambele ordini; unirea doar când amândouă arată același cod.
// Soniox e simulat „după conținut”: în sunetul de test, fiecare eșantion poartă numărul persoanei care
// vorbește, iar simulatorul dă etichetele în ordinea apariției, ca Soniox, pe fiecare flux.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { BancaVoci } from "../lib/asistent/voci.ts";
import {
  Recunoastere,
  asculta,
  combina,
  hotaraste,
  planifica,
  type ContextFlux,
  type Piesa,
} from "../lib/asistent/recunoastere.ts";
import type { CheieSoniox } from "../lib/asistent/soniox.ts";

const E_MS = 16; // eșantioane pe ms
const voce = (cine: number, ms: number) => new Int16Array(ms * E_MS).fill(cine);

class SonioxFals {
  static toate: SonioxFals[] = [];
  /** Vocea X luată drept Y, dacă Y s-a auzit deja pe flux (greșeala din proba reală N_C). */
  static confunda = new Map<number, number>();
  static automat = true;
  static tacut = false;
  readyState = 0;
  binaryType = "";
  trimise: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocoale?: string[]
  ) {
    SonioxFals.toate.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(d: unknown) {
    this.trimise.push(d);
    if (d === "" && SonioxFals.automat) queueMicrotask(() => this.raspunde());
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  config(): Record<string, unknown> {
    return JSON.parse(this.trimise[0] as string);
  }
  pcm(): Int16Array {
    const bucati = this.trimise.filter((x): x is ArrayBuffer => x instanceof ArrayBuffer).map((x) => new Int16Array(x));
    const tot = new Int16Array(bucati.reduce((s, x) => s + x.length, 0));
    let i = 0;
    for (const b of bucati) {
      tot.set(b, i);
      i += b.length;
    }
    return tot;
  }
  /** Un token final la fiecare 100 ms de vorbire, cu eticheta persoanei în ordinea apariției. */
  raspunde() {
    if (this.readyState !== 1) return;
    const pcm = this.pcm();
    const etichete = new Map<number, string>();
    const tokens: object[] = [];
    if (!SonioxFals.tacut)
      for (let ms = 0; ms * E_MS < pcm.length; ms += 100) {
        let cine = pcm[ms * E_MS];
        if (!cine) continue;
        const alt = SonioxFals.confunda.get(cine);
        if (alt !== undefined && etichete.has(alt)) cine = alt;
        if (!etichete.has(cine)) etichete.set(cine, String(etichete.size + 1));
        tokens.push({ text: " cuvânt", start_ms: ms, end_ms: ms + 60, is_final: true, speaker: etichete.get(cine) });
      }
    tokens.push({ text: "<fin>", is_final: true });
    this.onmessage?.({ data: JSON.stringify({ tokens, finished: true }) });
  }
}

function reset() {
  SonioxFals.toate = [];
  SonioxFals.confunda = new Map();
  SonioxFals.automat = true;
  SonioxFals.tacut = false;
}
const asteapta = async () => {
  for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
};

// ── planul și hotărârea ─────────────────────────────────────────────────────

test("Planul pune fragmentele și vocea nouă cu liniște între ele, în ambele ordini", () => {
  const fr = [
    { cod: "V3", bucati: [voce(3, 1000)] },
    { cod: "V1", bucati: [voce(1, 600), voce(1, 500)] },
  ];
  const nou = [voce(9, 800)];
  const scurt = (p: Piesa[]) => p.map((x) => `${x.rol}${x.cod ? ":" + x.cod : ""}@${x.s0}-${x.s1}`);
  const a = planifica(fr, nou, "fragmente");
  assert.deepEqual(scurt(a.piese), [
    "fragment:V3@0-1000",
    "liniste@1000-1300",
    "fragment:V1@1300-1900",
    "liniste@1900-2200",
    "fragment:V1@2200-2700",
    "liniste@2700-3000",
    "voce@3000-3800",
    "liniste@3800-4800",
  ]);
  assert.equal(a.ms, 4800);
  assert.equal(a.pcm.length, 4800 * E_MS);
  assert.equal(a.pcm[3000 * E_MS], 9);
  assert.equal(a.pcm[1000 * E_MS], 0);
  const b = planifica(fr, nou, "voce");
  assert.deepEqual(scurt(b.piese).slice(0, 3), ["voce@0-800", "liniste@800-1100", "fragment:V3@1100-2100"]);
  assert.equal(b.ms, 4800);
});

const tokeniPe = (s0: number, s1: number, speaker: string) => {
  const r: { start: number; speaker: string }[] = [];
  for (let ms = s0; ms < s1; ms += 200) r.push({ start: ms, speaker });
  return r;
};
const PIESE: Piesa[] = [
  { rol: "fragment", cod: "V3", s0: 0, s1: 5000 },
  { rol: "liniste", s0: 5000, s1: 5300 },
  { rol: "fragment", cod: "V1", s0: 5300, s1: 11_000 },
  { rol: "liniste", s0: 11_000, s1: 11_300 },
  { rol: "voce", s0: 11_300, s1: 16_000 },
  { rol: "liniste", s0: 16_000, s1: 17_000 },
];

test("Hotărârea: vocea nouă cu eticheta unui singur fragment e acel vorbitor", () => {
  const t = [...tokeniPe(0, 5000, "1"), ...tokeniPe(5300, 11_000, "2"), ...tokeniPe(11_300, 16_000, "2")];
  assert.deepEqual(hotaraste(t, PIESE), { rezultat: "cod", cod: "V1" });
});

test("Hotărârea: o etichetă pe care n-o are niciun fragment e o persoană nouă", () => {
  const t = [...tokeniPe(0, 5000, "1"), ...tokeniPe(5300, 11_000, "2"), ...tokeniPe(11_300, 16_000, "3")];
  assert.deepEqual(hotaraste(t, PIESE), { rezultat: "nou" });
});

test("Hotărârea: puțin text, etichete amestecate sau fragmente cu aceeași etichetă nu unesc nimic", () => {
  const putin = [...tokeniPe(0, 5000, "1"), ...tokeniPe(5300, 11_000, "2"), ...tokeniPe(11_300, 12_500, "2")];
  assert.equal(hotaraste(putin, PIESE).rezultat, "neclar");
  const amestec = [
    ...tokeniPe(0, 5000, "1"),
    ...tokeniPe(5300, 11_000, "2"),
    ...tokeniPe(11_300, 13_600, "2"),
    ...tokeniPe(13_600, 16_000, "3"),
  ];
  assert.equal(hotaraste(amestec, PIESE).rezultat, "neclar");
  const contopite = [...tokeniPe(0, 5000, "1"), ...tokeniPe(5300, 11_000, "1"), ...tokeniPe(11_300, 16_000, "1")];
  assert.equal(hotaraste(contopite, PIESE).rezultat, "neclar");
  const fragmentMut = [...tokeniPe(5300, 11_000, "2"), ...tokeniPe(11_300, 16_000, "3")];
  assert.equal(hotaraste(fragmentMut, PIESE).rezultat, "neclar", "fără eticheta unui fragment nu se poate spune „nou”");
});

test("Unirea cere ca ambele ordini să arate același cod", () => {
  assert.equal(combina({ rezultat: "cod", cod: "V1" }, { rezultat: "cod", cod: "V1" }), "V1");
  assert.equal(combina({ rezultat: "cod", cod: "V1" }, { rezultat: "nou" }), null, "cazul N_C din proba reală");
  assert.equal(combina({ rezultat: "cod", cod: "V1" }, { rezultat: "cod", cod: "V2" }), null);
  assert.equal(combina({ rezultat: "nou" }, { rezultat: "nou" }), null);
  assert.equal(combina({ rezultat: "neclar", motiv: "x" }, { rezultat: "cod", cod: "V1" }), null);
});

// ── fluxul scurt ────────────────────────────────────────────────────────────

const CHEIE: CheieSoniox = { api_key: "cheie-temporara", ws_url: "wss://soniox.simulat", model: "stt-rt-v6", config: {} };

test("Fluxul scurt: configurația fără traducere, tot sunetul în rafală, apoi sfârșitul; tokenii finali înapoi", async () => {
  reset();
  const plan = planifica([{ cod: "V1", bucati: [voce(1, 3000)] }], [voce(1, 2000)], "fragmente");
  const r = await asculta({
    cheie: async () => CHEIE,
    config: { language_hints: ["en", "ro"] },
    plan,
    ws: SonioxFals as never,
  });
  const ws = SonioxFals.toate[0];
  assert.deepEqual(ws.protocoale, ["soniox-api-key", "cheie-temporara"]);
  assert.deepEqual(ws.config(), {
    model: "stt-rt-v6",
    audio_format: "pcm_s16le",
    sample_rate: 16000,
    num_channels: 1,
    language_hints: ["en", "ro"],
    enable_speaker_diarization: true,
  });
  assert.deepEqual([...ws.pcm()], [...plan.pcm]);
  assert.equal(ws.trimise.at(-1), "");
  assert.equal(r.eroare, undefined);
  assert.equal(r.tokeni.length, 50, "câte unul la 100 ms de vorbire, fără „<fin>”");
  assert.equal(r.secunde, plan.ms / 1000, "se plătește cel puțin sunetul trimis");
  assert.equal(ws.readyState, 3);
});

test("Fluxul scurt se oprește la cerere și după prea multă așteptare", async () => {
  reset();
  SonioxFals.automat = false;
  const plan = planifica([{ cod: "V1", bucati: [voce(1, 3000)] }], [voce(1, 2000)], "voce");
  const semnal = { oprit: false, inchide: [] as (() => void)[] };
  const p = asculta({ cheie: async () => CHEIE, config: {}, plan, ws: SonioxFals as never, semnal });
  await asteapta();
  semnal.oprit = true;
  for (const f of semnal.inchide) f();
  const r = await p;
  assert.equal(r.eroare, "oprit");
  assert.equal(SonioxFals.toate[0].readyState, 3);
  const r2 = await asculta({ cheie: async () => CHEIE, config: {}, plan, ws: SonioxFals as never, asteptareMs: 20 });
  assert.equal(r2.eroare, "timp");
  const r3 = await asculta({
    cheie: async () => {
      throw new Error("409");
    },
    config: {},
    plan,
    ws: SonioxFals as never,
  });
  assert.equal(r3.eroare, "cheie");
  assert.equal(r3.secunde, 0);
});

// ── recunoașterea de-a lungul ședinței ──────────────────────────────────────

/** O replică: sunetul persoanei `cine` și tokenii codului ei, ca din fluxul principal. */
function vorbeste(r: Recunoastere, cod: string, cine: number, de: number, pana: number) {
  for (let ms = de; ms < pana; ms += 100) r.pcm(new Int16Array(1600).fill(cine), ms);
  for (let ms = de; ms + 60 <= pana; ms += 300) r.token(cod, ms, ms + 60);
}

function context(active: string[]) {
  const c = {
    chei: 0,
    platit: [] as number[],
    active,
    ctx: null as unknown as ContextFlux,
  };
  c.ctx = {
    cheie: async () => {
      c.chei++;
      return CHEIE;
    },
    config: () => ({
      language_hints: ["en"],
      translation: { type: "one_way", target_language: "ro" },
      enable_endpoint_detection: true,
    }),
    active: () => c.active,
    platit: (s) => c.platit.push(s),
  };
  return c;
}

function sedinta(unite = new Map<string, string>()) {
  const banca = new BancaVoci();
  const recunoscute: [string, string][] = [];
  const r = new Recunoastere({
    banca,
    codEfectiv: (cod) => unite.get(cod) ?? cod,
    onRecunoscut: (cod, tinta) => recunoscute.push([cod, tinta]),
    ws: SonioxFals as never,
  });
  return { r, banca, recunoscute, unite };
}

/** Prima parte a ședinței: V1 (persoana 1) și V2 (persoana 2), pe primul flux. */
function primaParte(s: ReturnType<typeof sedinta>) {
  const c = context(["V1", "V2"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V1");
  vorbeste(s.r, "V1", 1, 0, 6000);
  s.r.codNou("V2");
  vorbeste(s.r, "V2", 2, 6000, 12_000);
  s.r.opreste();
  return c;
}

test("Pe primul flux nu se recunoaște nimic: toți vorbitorii lui sunt încă pe conexiune", async () => {
  reset();
  const s = sedinta();
  primaParte(s);
  await asteapta();
  assert.equal(SonioxFals.toate.length, 0);
  assert.deepEqual(s.banca.coduri().sort(), ["V1", "V2"]);
});

test("După continuare, un vorbitor vechi sub cod nou e recunoscut după voce și unit", async () => {
  reset();
  const s = sedinta();
  primaParte(s);
  const c = context(["V3"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  vorbeste(s.r, "V3", 1, 100_000, 106_000); // persoana 1 revine
  s.r.token("V4", 107_000, 107_060); // replica se încheie
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2, "un flux pe fiecare ordine");
  assert.equal(c.chei, 2, "o cheie temporară pe flux");
  const cfg = SonioxFals.toate[0].config();
  assert.equal(cfg.translation, undefined);
  assert.equal(cfg.enable_endpoint_detection, undefined);
  assert.deepEqual(cfg.language_hints, ["en"]);
  assert.deepEqual(s.recunoscute, [["V3", "V1"]]);
  assert.equal(c.platit.length, 1);
  assert.ok(c.platit[0] > 30, `${c.platit[0]} s: două fluxuri cu fragmentele lui V1 și V2 și vocea nouă`);
});

test("O persoană nouă nu se unește cu nimeni, nici când o ordine o ia drept altcineva (proba N_C)", async () => {
  reset();
  SonioxFals.confunda.set(7, 1);
  const s = sedinta();
  primaParte(s);
  const c = context(["V3"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  vorbeste(s.r, "V3", 7, 100_000, 106_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2);
  assert.deepEqual(s.recunoscute, []);
  // nici după încă 10 s de vorbire nu se unește: reîncercarea dă la fel
  vorbeste(s.r, "V3", 7, 110_000, 116_000);
  s.r.inchide();
  vorbeste(s.r, "V3", 7, 120_000, 126_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 4, "o singură reîncercare");
  assert.deepEqual(s.recunoscute, []);
});

test("Un răspuns neclar se reîncearcă o dată, după încă 10 s de vorbire", async () => {
  reset();
  const s = sedinta();
  primaParte(s);
  const c = context(["V3"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  SonioxFals.tacut = true; // prima dată Soniox nu întoarce text
  vorbeste(s.r, "V3", 2, 100_000, 106_000);
  s.r.inchide();
  await asteapta();
  assert.deepEqual(s.recunoscute, []);
  SonioxFals.tacut = false;
  vorbeste(s.r, "V3", 2, 110_000, 113_000);
  s.r.inchide();
  vorbeste(s.r, "V3", 2, 114_000, 120_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2, "încă nu: n-au trecut 10 s de vorbire de la prima încercare");
  vorbeste(s.r, "V3", 2, 121_000, 124_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 4);
  assert.deepEqual(s.recunoscute, [["V3", "V2"]]);
});

test("Cine vorbește acum pe conexiune nu e candidat; fără candidați nu se deschide niciun flux", async () => {
  reset();
  const s = sedinta();
  primaParte(s);
  const c = context(["V3", "V2"]); // și V2 vorbește pe fluxul nou (s-a legat prin suprapunere)
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  vorbeste(s.r, "V3", 1, 100_000, 106_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2);
  const pcm = SonioxFals.toate[0].pcm();
  assert.ok(!pcm.includes(2), "fragmentul lui V2 nu se trimite");
  assert.deepEqual(s.recunoscute, [["V3", "V1"]]);

  reset();
  const t = sedinta();
  primaParte(t);
  t.r.leaga(context(["V3", "V1", "V2"]).ctx);
  t.r.codNou("V3");
  vorbeste(t.r, "V3", 1, 100_000, 106_000);
  t.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 0);
});

test("Un cod unit deja de mână nu se mai recunoaște; o persoană e reprezentată de fragmentul ei cel mai nou", async () => {
  reset();
  const s = sedinta();
  primaParte(s);
  // V3 a fost recunoscut ca V1 la o continuare anterioară: fragmentul lui e cel mai nou al lui V1
  s.r.leaga(context(["V3"]).ctx);
  s.r.codNou("V3");
  vorbeste(s.r, "V3", 5, 50_000, 56_000);
  s.r.opreste();
  s.unite.set("V3", "V1");
  s.unite.set("V5", "V2");
  const c = context(["V4", "V5"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V5"); // unit de mână între timp: nu se recunoaște
  vorbeste(s.r, "V5", 2, 100_000, 106_000);
  s.r.codNou("V4");
  vorbeste(s.r, "V4", 5, 107_000, 113_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2, "doar pentru V4");
  const pcm = SonioxFals.toate[0].pcm();
  assert.ok(pcm.includes(5) && !pcm.includes(1), "pentru V1 pleacă fragmentul cel nou, al lui V3");
  assert.ok(!pcm.includes(2), "V2 vorbește acum ca V5, deci nu e candidat");
  assert.deepEqual(s.recunoscute, [["V4", "V1"]]);
});

test("Câte o recunoaștere pe rând; oprirea fluxului o întrerupe fără unire și o plătește o dată", async () => {
  reset();
  SonioxFals.automat = false;
  const s = sedinta();
  primaParte(s);
  const c = context(["V3", "V4"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  s.r.codNou("V4");
  vorbeste(s.r, "V3", 1, 100_000, 106_000);
  vorbeste(s.r, "V4", 2, 106_000, 112_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2, "V4 așteaptă să se termine recunoașterea lui V3");
  s.r.opreste();
  await asteapta();
  assert.ok(SonioxFals.toate.every((w) => w.readyState === 3));
  assert.deepEqual(s.recunoscute, []);
  assert.equal(c.platit.length, 1);
  assert.ok(c.platit[0] > 30, `${c.platit[0]} s: sunetul a plecat tot la deschidere, deci se plătește tot`);
  assert.equal(SonioxFals.toate.length, 2, "după oprire nu mai pornește nimic");
});

test("Ținta unită de mână cât se ascultă: codul nou se unește cu cel la care duce ea", async () => {
  reset();
  SonioxFals.automat = false;
  const s = sedinta();
  primaParte(s);
  const c = context(["V3"]);
  s.r.leaga(c.ctx);
  s.r.codNou("V3");
  vorbeste(s.r, "V3", 1, 100_000, 106_000);
  s.r.inchide();
  await asteapta();
  assert.equal(SonioxFals.toate.length, 2);
  s.unite.set("V1", "V2"); // între timp, utilizatorul unește V1 cu V2
  for (const w of SonioxFals.toate) w.raspunde();
  await asteapta();
  assert.deepEqual(s.recunoscute, [["V3", "V2"]], "serverul urmează unirea un singur pas: ținta trebuie să fie cea de bază");
});
