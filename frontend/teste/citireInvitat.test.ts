// Citirea paginii invitatului (lib/asistent/citireInvitat.ts): câte o buclă pentru fiecare limbă de pe
// ecran. Pe serverul nou citirea următoare pleacă imediat, cu amprenta primită, și așteaptă pe server;
// pe cel de dinainte, o dată pe secundă. O coloană nu așteaptă după cealaltă.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  ASTEAPTA_S,
  CITIRE_MS,
  MIN_INTRE_CITIRI_MS,
  pornesteCitirea,
  type DupaEroare,
  type Pozitie,
} from "../lib/asistent/citireInvitat.ts";
import type { RaspunsFirInvitat } from "../lib/asistent/tipuri.ts";

type L = "tr" | "en";
type Cerere = { limba: L; dupa: number; v?: string; asteapta: number; semnal: AbortSignal };

const raspuns = (x: Partial<RaspunsFirInvitat> = {}): RaspunsFirInvitat => ({
  stare: "live",
  gazda_activa: true,
  pornita: true,
  limba: "tr",
  linii: [],
  deschis: null,
  ver: 0,
  titlu: "",
  ...x,
});

/** O promisiune ținută de test: se rezolvă sau se respinge când vrea el (sau când se anulează cererea). */
function amanat<T>(semnal?: AbortSignal) {
  let rezolva!: (x: T) => void;
  let respinge!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => {
    rezolva = a;
    respinge = b;
  });
  semnal?.addEventListener("abort", () => respinge(new Error("anulată")));
  return { p, rezolva, respinge };
}

const asteaptaCa = async (cond: () => boolean, mesaj: string) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(cond(), mesaj);
};

/** Bucla cu un server simulat: `raspunde(cerere)` dă răspunsul fiecărei cereri (sau o ține). */
function porneste(o: {
  limbi: L[];
  raspunde: (c: Cerere, n: number) => Promise<RaspunsFirInvitat>;
  laEroare?: (e: unknown) => DupaEroare;
  reintra?: () => Promise<void>;
  areBilet?: () => boolean;
  ceas?: { t: number };
}) {
  const cereri: Cerere[] = [];
  const raspunsuri: [L, RaspunsFirInvitat][] = [];
  const pauze: number[] = [];
  const pozitii = new Map<L, Pozitie>(o.limbi.map((l) => [l, { ver: 0 }]));
  const opreste = pornesteCitirea<L>({
    limbi: o.limbi,
    pozitii,
    citeste: (limba, p, semnal) => {
      const c = { limba, ...p, semnal };
      cereri.push(c);
      return o.raspunde(c, cereri.length);
    },
    reintra: o.reintra ?? (async () => {}),
    areBilet: o.areBilet,
    laRaspuns: (l, r) => raspunsuri.push([l, r]),
    laEroare: o.laEroare ?? (() => "gata"),
    dormi: async (ms) => {
      pauze.push(ms);
      await new Promise((r) => setTimeout(r, 0));
    },
    acum: () => o.ceas?.t ?? 0,
  });
  return { cereri, raspunsuri, pauze, pozitii, opreste };
}

test("pe serverul nou, citirea următoare pleacă imediat, cu amprenta, versiunea și așteptarea", async () => {
  const ceas = { t: 0 };
  const x = porneste({
    limbi: ["tr"],
    ceas,
    raspunde: async (c, n) => {
      ceas.t += 5000; // a așteptat pe server până a apărut ceva nou
      if (n >= 3) return new Promise(() => {}); // a treia rămâne la așteptare
      return raspuns({ v: `a${n}`, ver: n });
    },
  });
  await asteaptaCa(() => x.cereri.length === 3, "trei cereri");
  assert.deepEqual(
    x.cereri.map(({ dupa, v, asteapta }) => ({ dupa, v, asteapta })),
    [
      { dupa: 0, v: undefined, asteapta: ASTEAPTA_S },
      { dupa: 1, v: "a1", asteapta: ASTEAPTA_S },
      { dupa: 2, v: "a2", asteapta: ASTEAPTA_S },
    ]
  );
  assert.deepEqual(x.pauze, []); // nicio pauză între citiri
  assert.equal(x.raspunsuri.length, 2);
  x.opreste();
});

test("pe serverul de dinainte (fără amprentă), citește ca până acum, o dată pe secundă", async () => {
  const x = porneste({ limbi: ["tr"], raspunde: async (c, n) => (n >= 3 ? new Promise(() => {}) : raspuns({ ver: n })) });
  await asteaptaCa(() => x.cereri.length === 3, "trei cereri");
  assert.deepEqual(x.pauze, [CITIRE_MS, CITIRE_MS]);
  x.opreste();
});

test("dacă serverul ar răspunde mereu pe loc, o coloană tot nu citește mai des de MIN_INTRE_CITIRI_MS", async () => {
  const ceas = { t: 0 };
  const x = porneste({
    limbi: ["tr"],
    ceas,
    raspunde: async (c, n) => {
      ceas.t += 40;
      return n >= 3 ? new Promise(() => {}) : raspuns({ v: "mereu-alta" + n, ver: n });
    },
  });
  await asteaptaCa(() => x.cereri.length === 3, "trei cereri");
  assert.deepEqual(x.pauze, [MIN_INTRE_CITIRI_MS - 40, MIN_INTRE_CITIRI_MS - 40]);
  x.opreste();
});

test("o coloană nu așteaptă după cealaltă", async () => {
  const ceas = { t: 0 };
  const x = porneste({
    limbi: ["tr", "en"],
    ceas,
    raspunde: async (c, n) => {
      if (c.limba === "en") return amanat<RaspunsFirInvitat>(c.semnal).p; // engleza n-are nimic nou
      ceas.t += 1000;
      return n > 6 ? new Promise(() => {}) : raspuns({ v: `t${n}`, ver: n });
    },
  });
  await asteaptaCa(() => x.raspunsuri.filter(([l]) => l === "tr").length >= 3, "turca primește răspunsuri");
  assert.equal(x.raspunsuri.filter(([l]) => l === "en").length, 0);
  assert.equal(x.cereri.filter((c) => c.limba === "en").length, 1);
  x.opreste();
});

test("încheierea oprește toate coloanele, cu tot cu cererea care așteaptă pe server", async () => {
  let en: Cerere | undefined;
  const x = porneste({
    limbi: ["tr", "en"],
    raspunde: async (c) => {
      if (c.limba === "en") {
        en = c;
        return amanat<RaspunsFirInvitat>(c.semnal).p;
      }
      await new Promise((r) => setTimeout(r, 5));
      return raspuns({ stare: "incheiata", v: "gata" });
    },
  });
  await asteaptaCa(() => x.raspunsuri.length === 1, "răspunsul de încheiere");
  assert.equal(en?.semnal.aborted, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.cereri.length, 2); // nimic după
});

test("oprirea anulează cererile în drum și nu mai citește", async () => {
  const x = porneste({ limbi: ["tr", "en"], raspunde: async (c) => amanat<RaspunsFirInvitat>(c.semnal).p });
  await asteaptaCa(() => x.cereri.length === 2, "două cereri");
  x.opreste();
  assert.ok(x.cereri.every((c) => c.semnal.aborted));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.cereri.length, 2);
  assert.equal(x.raspunsuri.length, 0);
});

test("biletul expirat pe ambele coloane: o singură reintrare, apoi citesc amândouă", async () => {
  let reintrari = 0;
  const intrare = amanat<void>();
  const x = porneste({
    limbi: ["tr", "en"],
    raspunde: async (c, n) => {
      if (n <= 2) throw new Error("401");
      return n <= 4 ? raspuns({ v: "x", ver: 1 }) : new Promise(() => {});
    },
    laEroare: () => "bilet",
    reintra: () => {
      reintrari++;
      return intrare.p;
    },
  });
  await asteaptaCa(() => reintrari === 1 && x.pauze.length === 2, "ambele coloane au cerut bilet");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reintrari, 1); // a doua coloană a așteptat aceeași reintrare
  intrare.rezolva();
  await asteaptaCa(() => x.raspunsuri.length === 2, "amândouă citesc după reintrare");
  assert.equal(reintrari, 1);
  x.opreste();
});

test("fără bilet (pagina reîncărcată): întâi biletul, o dată pentru ambele coloane, fără o citire respinsă", async () => {
  let bilet = "";
  let reintrari = 0;
  const intrare = amanat<void>();
  const ceas = { t: 0 };
  const x = porneste({
    limbi: ["tr", "en"],
    ceas,
    areBilet: () => bilet !== "",
    reintra: () => {
      reintrari++;
      return intrare.p.then(() => {
        bilet = "nou";
      });
    },
    raspunde: async (c, n) => {
      ceas.t += 1000; // a așteptat pe server
      return n <= 2 ? raspuns({ v: "x", ver: 1 }) : new Promise(() => {});
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(x.cereri.length, 0); // nicio citire cu biletul gol
  assert.equal(reintrari, 1);
  intrare.rezolva();
  await asteaptaCa(() => x.raspunsuri.length === 2, "amândouă citesc cu biletul nou");
  assert.equal(reintrari, 1);
  assert.deepEqual(x.pauze, []); // nici pauza de după o citire respinsă
  x.opreste();
});

test("după o eroare, reîncearcă după cât spune pagina; o problemă definitivă oprește tot", async () => {
  const erori = ["conexiune", "definitiv"];
  const x = porneste({
    limbi: ["tr"],
    raspunde: async () => {
      throw new Error(erori.shift() ?? "?");
    },
    laEroare: (e) => ((e as Error).message === "conexiune" ? 3000 : "gata"),
  });
  await asteaptaCa(() => x.cereri.length === 2, "a reîncercat o dată");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(x.pauze, [3000]);
  assert.equal(x.cereri.length, 2);
});

test("pozițiile rămân la zi: o coloană păstrată continuă de unde a rămas", async () => {
  const x = porneste({ limbi: ["tr"], raspunde: async (c, n) => (n >= 2 ? new Promise(() => {}) : raspuns({ v: "a", ver: 7 })) });
  await asteaptaCa(() => x.cereri.length === 2, "două cereri");
  assert.deepEqual(x.pozitii.get("tr"), { ver: 7, v: "a" });
  x.opreste();
});
