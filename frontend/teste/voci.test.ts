// Banca de voci (lib/asistent/voci.ts): ce sunet păstrează pentru fiecare cod de vorbitor, din tokenii
// finali și din sunetul trimis, și cum trece de o reîncărcare a paginii.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { BancaVoci, FRAGMENT_MS, type DepozitVoci, type IntrareVoce } from "../lib/asistent/voci.ts";

/** O bucată de 100 ms (1600 de eșantioane), umplută cu numărul ei: testele văd ce s-a tăiat. */
const bucata = (ms: number) => new Int16Array(1600).fill(ms / 100);
/** Sunetul ședinței de la `de` la `pana` (exclusiv), în bucăți de 100 ms. */
function sunet(b: BancaVoci, de: number, pana: number): (string | null)[] {
  const r: (string | null)[] = [];
  for (let ms = de; ms < pana; ms += 100) r.push(b.pcm(bucata(ms), ms));
  return r.filter((x) => x);
}
/** Tokenii unei replici: câte unul la 300 ms, ca la Soniox (fiecare de 60 ms). */
function replica(b: BancaVoci, cod: string, de: number, pana: number): (string | null)[] {
  const r: (string | null)[] = [];
  for (let ms = de; ms <= pana; ms += 300) r.push(b.token(cod, ms, ms + 60));
  return r.filter((x) => x);
}
const numere = (pcm: Int16Array) => [...new Set(pcm)];

function depozit() {
  const date = new Map<string, IntrareVoce[]>();
  const d: DepozitVoci & { date: typeof date } = {
    date,
    citeste: async (sid) => (date.get(sid) ?? []).map((x) => ({ ...x })),
    scrie: async (sid, intrare) => {
      const v = (date.get(sid) ?? []).filter((x) => x.cod !== intrare.cod);
      date.set(sid, [...v, { ...intrare }]);
    },
    sterge: async (sid) => {
      date.delete(sid);
    },
  };
  return d;
}

test("O replică intră în bancă când vorbește altcineva, cu 200 ms de sunet în jurul ei", () => {
  const b = new BancaVoci();
  sunet(b, 0, 20_000);
  assert.deepEqual(replica(b, "V1", 1000, 3700), []); // ultimul token la 3700, deci vorbirea până la 3760
  assert.equal(b.fragment("V1"), undefined, "replica deschisă nu e încă în bancă");
  assert.equal(b.token("V2", 4500, 4560), "V1");
  const f = b.fragment("V1");
  assert.ok(f);
  assert.equal(f.bucati.length, 1);
  assert.equal(f.bucati[0].start, 800);
  assert.equal(f.bucati[0].end, 4000);
  assert.deepEqual(numere(f.bucati[0].pcm), Array.from({ length: 32 }, (_, i) => 8 + i));
  assert.equal(b.ms("V1"), 3200, "sunetul păstrat, cu marginile");
  assert.deepEqual(b.coduri(), ["V1"]);
});

test("O interjecție (sub 1 s) nu intră: poate fi vorbire peste altcineva", () => {
  const b = new BancaVoci();
  sunet(b, 0, 10_000);
  replica(b, "V1", 1000, 1300);
  assert.equal(b.token("V2", 2000, 2060), null);
  assert.equal(b.fragment("V1"), undefined);
});

test("Pentru fiecare cod rămân cele mai noi ~6 s, din replici diferite, iar cea mai veche se taie", () => {
  const b = new BancaVoci();
  sunet(b, 0, 25_000);
  replica(b, "V1", 1000, 4000); // sunetul 800–4300
  replica(b, "V2", 5000, 7000);
  replica(b, "V1", 8000, 10_000); // 7800–10100
  replica(b, "V2", 11_000, 12_000); // sub 1 s de vorbire: nu intră
  replica(b, "V1", 13_000, 17_200); // 12800–17500
  b.token("V2", 18_000, 18_060);
  const f = b.fragment("V1");
  assert.ok(f);
  assert.deepEqual(
    f.bucati.map((x) => [x.start, x.end]),
    [
      [8400, 10_100],
      [12_800, 17_500],
    ],
    "prima replică a ieșit, iar a doua s-a tăiat de la început, cât să încapă"
  );
  assert.equal(b.ms("V1"), FRAGMENT_MS);
  assert.equal(f.bucati[0].pcm.length, 1700 * 16);
  assert.deepEqual(numere(f.bucati[0].pcm), Array.from({ length: 17 }, (_, i) => 84 + i));
  assert.equal(b.totalMs("V1"), 3060 + 1860 + 4260, "totalul numără toată vorbirea din pagina asta");
  assert.equal(f.actualizat, 17_500, "sfârșitul ultimei replici, pe ceasul ședinței");
  assert.equal(b.fragment("V2")!.bucati.length, 1);
});

test("Un monolog se taie în replici de cel mult 6 s, ca sunetul să fie încă în inel", () => {
  const b = new BancaVoci();
  sunet(b, 0, 25_000);
  const inchise = replica(b, "V1", 1000, 15_000);
  assert.deepEqual(inchise, ["V1", "V1"], "replica se închide singură la 6 s de vorbire");
  assert.ok(b.ms("V1") <= FRAGMENT_MS);
  const f = b.fragment("V1");
  assert.ok(f);
  assert.deepEqual(
    f.bucati.map((x) => [x.start, x.end]),
    [[6800, 13_000]],
    "a doua replică (7000–12760) ajunge singură; din prima n-ar mai încăpea nici 1 s"
  );
});

test("Fără token nou 8 s de sunet, replica s-a încheiat (de pildă, urmează liniște)", () => {
  const b = new BancaVoci();
  sunet(b, 0, 4000);
  replica(b, "V1", 1000, 3100); // ultimul cuvânt se termină la 3160
  assert.deepEqual(sunet(b, 4000, 11_000), []);
  assert.deepEqual(sunet(b, 11_000, 12_000), ["V1"], "la 11,2 s de sunet: 8 s fără token");
  assert.ok(b.fragment("V1"));
});

test("La pauză sau la oprire, replica deschisă se păstrează", () => {
  const b = new BancaVoci();
  sunet(b, 0, 5000);
  replica(b, "V3", 1000, 3400);
  assert.equal(b.inchide(), "V3");
  assert.equal(b.inchide(), null, "o singură dată");
  assert.ok(b.fragment("V3"));
});

test("O replică al cărei sunet a ieșit din inel (mai vechi de 30 s) nu strică banca", () => {
  const b = new BancaVoci();
  replica(b, "V1", 1000, 3000);
  sunet(b, 40_000, 41_000);
  assert.equal(b.inchide(), null);
  assert.equal(b.fragment("V1"), undefined);
});

test("Banca trece de o reîncărcare prin depozit și se șterge la finalizare", async () => {
  const dep = depozit();
  const b = new BancaVoci({ sid: "s1", depozit: dep });
  sunet(b, 0, 10_000);
  replica(b, "V1", 1000, 4000);
  b.inchide();
  await new Promise((ok) => setImmediate(ok));
  assert.equal(dep.date.get("s1")?.length, 1);
  const dupa = new BancaVoci({ sid: "s1", depozit: dep });
  await dupa.incarca();
  assert.deepEqual(numere(dupa.fragment("V1")!.bucati[0].pcm), numere(b.fragment("V1")!.bucati[0].pcm));
  assert.equal(dupa.ms("V1"), b.ms("V1"));
  await dupa.sterge();
  assert.equal(dupa.fragment("V1"), undefined);
  assert.equal(dep.date.get("s1"), undefined);
});

test("La încărcare nu se pierde ce s-a strâns între timp în pagină", async () => {
  const dep = depozit();
  const vechi = new BancaVoci({ sid: "s1", depozit: dep });
  sunet(vechi, 0, 10_000);
  replica(vechi, "V1", 1000, 4000);
  vechi.inchide();
  await new Promise((ok) => setImmediate(ok));
  const b = new BancaVoci({ sid: "s1", depozit: dep });
  sunet(b, 50_000, 60_000);
  replica(b, "V1", 51_000, 55_000);
  b.inchide();
  await b.incarca();
  assert.equal(b.fragment("V1")!.bucati[0].start, 50_800, "replica mai nouă din pagină rămâne");
});
