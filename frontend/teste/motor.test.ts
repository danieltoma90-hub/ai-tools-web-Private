// Motorul ședinței (lib/asistent/motor.ts), cu piese simulate: captura, fluxul Soniox, firele
// invitaților și asamblorul nu ating browserul, iar cheia, fluxul, pauza și oprirea se pot ține în
// așteptare, ca un clic să cadă exact în mijlocul unei porniri sau al unei pauze.
// Rulare: npm test (node --experimental-transform-types --test "teste/*.test.ts")
import test from "node:test";
import assert from "node:assert/strict";
import type { RezultatCaptare } from "../lib/asistent/audio.ts";
import type { LegaturaFlux } from "../lib/asistent/recunoastere.ts";
import type { CheieSoniox } from "../lib/asistent/soniox.ts";
import type { Segment } from "../lib/asistent/tipuri.ts";
import {
  MotorSedinta,
  type ApeluriAsamblor,
  type AsamblorMotor,
  type CapturaMotor,
  type DepsMotor,
  type FireMotor,
  type FluxMotor,
  type OptiuniFlux,
} from "../lib/asistent/motor.ts";

type Amanat<T> = { p: Promise<T>; ok: (v: T) => void; nu: (e: unknown) => void };
function amanat<T = void>(): Amanat<T> {
  let ok!: (v: T) => void;
  let nu!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => {
    ok = a;
    nu = b;
  });
  return { p, ok, nu };
}
/** Lasă bucla motorului să înainteze până la următoarea așteptare adevărată. */
async function liniste() {
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
}

const REZ: RezultatCaptare = { microfon: true, online: true, avertizari: [] };
const CHEIE: CheieSoniox = { api_key: "k", ws_url: "wss://x", model: "stt-rt-v6", config: { translation: { type: "one_way", target_language: "ro" } } };

class CapturaFalsa implements CapturaMotor {
  pornire = amanat<RezultatCaptare>();
  rec: ((b: Blob) => void) | null = null;
  inregistrari = 0;
  inPauza = false;
  oprita = false;
  onPcm: (pcm: Int16Array) => void = () => {};
  onNivel: (mic: number, online: number) => void = () => {};
  onSursaOprita: (sursa: "microfon" | "online") => void = () => {};
  constructor(
    private readonly jurnal: string[],
    private readonly nume: string
  ) {}
  porneste() {
    this.jurnal.push(`${this.nume}:porneste`);
    return this.pornire.p;
  }
  pauza(p: boolean) {
    this.inPauza = p;
  }
  get inregistreaza() {
    return !!this.rec;
  }
  pornesteInregistrarea(_ms: number, cb: (b: Blob) => void) {
    this.rec = cb;
    this.inregistrari++;
    this.jurnal.push(`${this.nume}:inregistrare`);
  }
  opresteInregistrarea() {
    this.rec = null;
    return Promise.resolve();
  }
  async opreste() {
    await this.opresteInregistrarea();
    this.oprita = true;
    this.jurnal.push(`${this.nume}:opreste`);
  }
  /** 100 ms de sunet, ca de la worklet. */
  sunet() {
    this.onPcm(new Int16Array(1600));
  }
  /** O bucată de 30 s din înregistrare. */
  bucata() {
    this.rec?.(new Blob(["x"]));
  }
}

class FluxFals implements FluxMotor {
  pornire = amanat();
  pauzaInCurs: Amanat<void> | null = null;
  oprire: Amanat<void> | null = null;
  config: Record<string, unknown> = {};
  schimbari: Record<string, unknown>[] = [];
  trimise = 0;
  secundeLive = 0;
  secundeTraducere = 0;
  inPauza = false;
  oprit = false;
  constructor(
    readonly opt: OptiuniFlux,
    private readonly jurnal: string[],
    private readonly o: Optiuni
  ) {
    if (!o.fluxAmanat) this.pornire.ok();
    if (o.oprireAmanata) this.oprire = amanat();
  }
  porneste(config: Record<string, unknown>) {
    this.config = config;
    this.jurnal.push("flux:porneste");
    return this.pornire.p;
  }
  trimite() {
    if (this.inPauza || this.oprit) return;
    this.trimise++;
    this.secundeLive += 0.1;
    this.secundeTraducere += 0.1;
  }
  pauza(p: boolean) {
    this.inPauza = p;
    if (!p || !this.o.pauzaAmanata) return Promise.resolve();
    this.pauzaInCurs = amanat();
    return this.pauzaInCurs.p;
  }
  schimba(m: Record<string, unknown>) {
    this.schimbari.push(m);
    return Promise.resolve();
  }
  opreste() {
    this.oprit = true;
    this.jurnal.push("flux:opreste");
    return this.oprire?.p ?? Promise.resolve();
  }
}

class FireFalse implements FireMotor {
  pcmuri = 0;
  sec = 0;
  inPauza = false;
  oprite = false;
  hints: string[][] = [];
  seteazaActiv() {}
  limbaPrincipala() {}
  limbaVorbita(h: string[]) {
    this.hints.push(h);
  }
  principalSegment() {}
  principalTraducere() {}
  principalDeschis() {}
  principalProvizoriu() {}
  pcm() {
    this.pcmuri++;
  }
  pauza(p: boolean) {
    this.inPauza = p;
  }
  async opreste() {
    this.oprite = true;
  }
  secunde() {
    return this.sec;
  }
}

class AsamblorFals implements AsamblorMotor {
  inchideri = 0;
  constructor(readonly cb: ApeluriAsamblor) {}
  token() {}
  traducere() {}
  deschis(): Segment | null {
    return null;
  }
  inchide() {
    this.inchideri++;
  }
  verificaLiniste() {}
}

type Optiuni = {
  cheieAmanata?: boolean;
  fluxAmanat?: boolean;
  pauzaAmanata?: boolean;
  oprireAmanata?: boolean;
  capturaAmanata?: boolean;
  baza?: number;
  soniox?: { live: number; traducere: number; invitati: number };
  incarcare?: (r: number, parte: number, fila?: string) => Promise<void>;
  /** Scrierea pe disc a unei bucăți (implicit, pe loc). */
  pastreaza?: () => Promise<void>;
  recunoastere?: LegaturaFlux;
};

function scena(o: Optiuni = {}) {
  const jurnal: string[] = [];
  const capturi: CapturaFalsa[] = [];
  const fluxuri: FluxFals[] = [];
  const fire: FireFalse[] = [];
  const asambloare: AsamblorFals[] = [];
  const evenimente: string[] = [];
  const erori: string[] = [];
  const pierdute: number[] = [];
  const incarcari: boolean[] = [];
  /** Pașii unei bucăți: scrisă pe disc („disc+”), urcată („urcat”), ștearsă de pe disc („disc-”). */
  const ordine: string[] = [];
  const urcate: string[] = [];
  const sterse: string[] = [];
  const disc = new Set<string>();
  const ramase: number[] = [];
  const stari: string[] = [];
  const rotiri: (() => void)[] = [];
  const chei: Amanat<CheieSoniox>[] = [];
  let ceas = 1000;
  const deps: DepsMotor = {
    sid: "s1",
    surse: { microfon: true, online: true },
    limbi: ["tr", "en", "ro"],
    fabrici: {
      captura: () => {
        const c = new CapturaFalsa(jurnal, "noua");
        if (!o.capturaAmanata) c.pornire.ok(REZ);
        capturi.push(c);
        return c;
      },
      flux: (opt) => {
        const f = new FluxFals(opt, jurnal, o);
        fluxuri.push(f);
        return f;
      },
      fire: () => {
        const f = new FireFalse();
        fire.push(f);
        return f;
      },
      asamblor: (_n, cb) => {
        const a = new AsamblorFals(cb);
        asambloare.push(a);
        return a;
      },
    },
    cheie: () => {
      jurnal.push("cheie");
      if (!o.cheieAmanata) return Promise.resolve(CHEIE);
      const a = amanat<CheieSoniox>();
      chei.push(a);
      return a.p;
    },
    bilet: async () => "bilet",
    incarcaBucata: async (r, parte, _bucata, _start, fila) => {
      if (o.incarcare) await o.incarcare(r, parte, fila);
      const b = `r${r}-${parte}${fila ? `@${fila}` : ""}`;
      urcate.push(b);
      ordine.push(`urcat ${b}`);
    },
    bucati: {
      pastreaza: (b) => {
        ordine.push(`disc+ r${b.r}-${b.parte}`);
        disc.add(`r${b.r}-${b.parte}`);
        return o.pastreaza ? o.pastreaza() : Promise.resolve();
      },
      uita: async (r, parte) => {
        ordine.push(`disc- r${r}-${parte}`);
        sterse.push(`r${r}-${parte}`);
        disc.delete(`r${r}-${parte}`);
      },
    },
    capatSegmente: () => 0,
    ultimulN: () => 0,
    codNou: () => "V1",
    recunoastere: o.recunoastere,
    subiect: () => "",
    sursa: () => "",
    la: {
      stare: (s, d) => stari.push(`${s}/${d}`),
      surse: () => {},
      segment: () => {},
      traducere: () => {},
      deschis: () => {},
      provizoriu: () => {},
      stareFlux: () => {},
      nivel: () => {},
      sursaOprita: () => {},
      invitati: () => {},
      fluxuriInvitati: () => {},
      eveniment: (t) => evenimente.push(t),
      bucataPierduta: (ms) => pierdute.push(ms),
      incarcare: (blocata) => incarcari.push(blocata),
      ramase: (n) => ramase.push(n),
      eroare: (m) => erori.push(m),
    },
    acum: () => ceas,
    programeaza: (fn) => {
      rotiri.push(fn);
      return () => {
        const i = rotiri.indexOf(fn);
        if (i >= 0) rotiri.splice(i, 1);
      };
    },
    asteapta: async () => {},
  };
  const motor = new MotorSedinta(deps, {
    baza: o.baza ?? 0,
    rulari: [],
    soniox: o.soniox ?? { live: 0, traducere: 0, invitati: 0 },
    limba: "tr",
    tinta: "ro",
    link: false,
  });
  const captura = new CapturaFalsa(jurnal, "data");
  captura.pornire.ok(REZ);
  return {
    motor,
    captura,
    capturaNoua: (nume: string) => new CapturaFalsa(jurnal, nume),
    capturi,
    fluxuri,
    fire,
    asambloare,
    jurnal,
    evenimente,
    erori,
    pierdute,
    incarcari,
    ordine,
    urcate,
    sterse,
    disc,
    ramase,
    stari,
    rotiri,
    chei,
    ceas: (t: number) => {
      ceas = t;
    },
  };
}

test("pornește cu captura dată: cheia, apoi fluxul cu indiciile de limbă, apoi înregistrarea", async () => {
  const s = scena();
  assert.equal(await s.motor.porneste({ captura: s.captura }), true);
  assert.equal(s.motor.stare, "live");
  assert.equal(s.capturi.length, 0, "nicio captură nouă");
  assert.equal(s.fluxuri.length, 1);
  assert.deepEqual(s.fluxuri[0].config.language_hints, ["tr", "en", "ro"]);
  assert.deepEqual(s.fluxuri[0].config.translation, CHEIE.config.translation);
  assert.equal(s.captura.inregistrari, 1);
  const j = s.jurnal;
  assert.ok(j.indexOf("cheie") < j.indexOf("flux:porneste") && j.indexOf("flux:porneste") < j.indexOf("data:inregistrare"), j.join(" → "));
});

test("La închiderea paginii, fraza deschisă se încheie pe loc, chiar în mijlocul unui pas", async () => {
  const s = scena({ pauzaAmanata: true });
  await s.motor.porneste({ captura: s.captura });
  s.motor.pauza(true); // pasul pauzei așteaptă încheierea frazei la Soniox
  await liniste();
  const a = s.asambloare[0];
  const inainte = a.inchideri;
  s.motor.inchideFraza(); // sincron: pagina se închide imediat după
  assert.equal(a.inchideri, inainte + 1);
  s.fluxuri[0].pauzaInCurs?.ok();
  await liniste();
  // fără motor pornit nu e nimic de închis
  scena().motor.inchideFraza();
});

test("Oprirea nu taie fraza în curs: se închide abia după ce Soniox a încheiat vorbirea primită", async () => {
  const s = scena({ oprireAmanata: true });
  await s.motor.porneste({ captura: s.captura });
  const a = s.asambloare[0];
  const gata = s.motor.opreste();
  await liniste();
  // ultimele cuvinte (și traducerea lor) vin cât fluxul se încheie: fraza trebuie să le aștepte
  assert.equal(a.inchideri, 0, "fraza rămâne deschisă cât fluxul se încheie");
  s.fluxuri[0].oprire!.ok();
  await gata;
  assert.ok(a.inchideri >= 1, "după încheierea fluxului, fraza se închide");
});

test("O cerere care nu schimbă nimic nu blochează motorul (Oprește pe un motor oprit, apoi pornește)", async () => {
  const s = scena();
  await s.motor.opreste();
  s.motor.pauza(true);
  assert.equal(await s.motor.porneste({ captura: s.captura }), true);
  assert.equal(s.motor.stare, "live");
});

test("Pauză apăsat cât încă pornește: înregistrarea nu pornește deloc, fluxul intră în pauză", async () => {
  const s = scena({ cheieAmanata: true });
  const p = s.motor.porneste({ captura: s.captura });
  await liniste();
  s.motor.pauza(true);
  s.chei[0].ok(CHEIE);
  assert.equal(await p, true);
  assert.equal(s.motor.stare, "pauza");
  assert.equal(s.captura.inregistrari, 0, "nicio înregistrare");
  assert.equal(s.captura.inPauza, true);
  assert.equal(s.fluxuri[0].inPauza, true);
  assert.equal(s.fire[0].inPauza, true);
  assert.deepEqual(s.evenimente, ["pauza"]);
});

test("Oprește cât se așteaptă cheia: nu se deschide niciun flux, captura se oprește", async () => {
  const s = scena({ cheieAmanata: true });
  const p = s.motor.porneste({ captura: s.captura });
  await liniste();
  const o = s.motor.opreste();
  s.chei[0].ok(CHEIE);
  await o;
  assert.equal(await p, false);
  assert.equal(s.fluxuri.length, 0, "niciun flux Soniox");
  assert.equal(s.captura.oprita, true);
  assert.equal(s.captura.inregistrari, 0);
  assert.equal(s.motor.stare, "oprit");
});

test("Oprește cât se deschide fluxul: fluxul se închide imediat ce a pornit, înregistrarea nu pornește", async () => {
  const s = scena({ fluxAmanat: true });
  const p = s.motor.porneste({ captura: s.captura });
  await liniste();
  assert.equal(s.fluxuri.length, 1);
  const o = s.motor.opreste();
  s.fluxuri[0].pornire.ok();
  await o;
  assert.equal(await p, false);
  assert.equal(s.fluxuri[0].oprit, true, "fluxul închis");
  assert.equal(s.fire[0].oprite, true, "firele invitaților închise");
  assert.equal(s.captura.inregistrari, 0);
  assert.equal(s.captura.oprita, true);
});

test("Al doilea clic pe „Reia”, cât pornește primul, nu mai cere încă o captură și nici alt flux", async () => {
  const s = scena({ capturaAmanata: true });
  const p1 = s.motor.porneste();
  const p2 = s.motor.porneste();
  await liniste();
  assert.equal(s.capturi.length, 1);
  s.capturi[0].pornire.ok(REZ);
  assert.deepEqual([await p1, await p2], [true, true]);
  assert.equal(s.fluxuri.length, 1);
  assert.equal(s.capturi[0].inregistrari, 1);
});

test("O captură dată cât motorul pornește deja se oprește pe loc (microfonul nu rămâne deschis)", async () => {
  const s = scena({ cheieAmanata: true });
  void s.motor.porneste({ captura: s.captura });
  const aDoua = s.capturaNoua("a-doua");
  void s.motor.porneste({ captura: aDoua });
  await liniste();
  assert.equal(aDoua.oprita, true);
  assert.equal(s.captura.oprita, false);
});

test("Din clipa cererii de pauză nu mai pleacă sunet spre Soniox, chiar dacă motorul încă pornește", async () => {
  const s = scena({ fluxAmanat: true });
  const p = s.motor.porneste({ captura: s.captura });
  await liniste();
  s.captura.sunet();
  assert.equal(s.fluxuri[0].trimise, 1, "cât se vrea live, sunetul curge");
  s.motor.pauza(true);
  s.captura.sunet();
  s.captura.sunet();
  assert.equal(s.fluxuri[0].trimise, 1, "nimic după cererea de pauză");
  assert.equal(s.fire[0].pcmuri, 1);
  assert.equal(s.motor.ceasAudio, 100, "ceasul sunetului nu înaintează în pauză");
  s.fluxuri[0].pornire.ok();
  await p;
  assert.equal(s.motor.stare, "pauza");
});

test("Pauză, apoi Reia cât încă se închide fraza: reluarea vine după pauză, cu o singură înregistrare nouă", async () => {
  const s = scena({ pauzaAmanata: true });
  await s.motor.porneste({ captura: s.captura });
  s.motor.pauza(true);
  await liniste();
  assert.equal(s.captura.rec, null, "înregistrarea se oprește odată cu apăsarea");
  s.motor.pauza(false);
  s.fluxuri[0].pauzaInCurs!.ok();
  await liniste();
  assert.equal(s.motor.stare, "live");
  assert.deepEqual(s.evenimente, ["pauza", "reluare"]);
  assert.equal(s.captura.inregistrari, 2);
  assert.equal(s.captura.inPauza, false);
  assert.equal(s.fluxuri[0].inPauza, false);
});

test("Oprit în timpul pauzei, cât fraza încă se închide: după închiderea ei se oprește tot", async () => {
  const s = scena({ pauzaAmanata: true });
  await s.motor.porneste({ captura: s.captura });
  s.motor.pauza(true);
  await liniste();
  const o = s.motor.opreste();
  s.fluxuri[0].pauzaInCurs!.ok();
  await o;
  assert.equal(s.motor.stare, "oprit");
  assert.equal(s.fluxuri[0].oprit, true);
  assert.equal(s.fire[0].oprite, true);
  assert.equal(s.captura.oprita, true);
  assert.ok(s.asambloare[0].inchideri >= 1, "fraza deschisă se închide");
});

test("Oprirea îngheață ceasul la ora apăsării; continuarea pornește de acolo", async () => {
  const s = scena({ baza: 60_000, oprireAmanata: true });
  s.ceas(1000);
  await s.motor.porneste({ captura: s.captura });
  s.ceas(11_000);
  assert.equal(s.motor.timp(), 70_000);
  const o = s.motor.opreste();
  s.ceas(20_000); // închiderea fluxurilor durează
  s.fluxuri[0].oprire!.ok();
  await o;
  assert.equal(s.motor.timp(), 70_000);
  s.ceas(500_000);
  assert.equal(s.motor.timp(), 70_000, "stă pe loc cât e oprit");
  await s.motor.porneste();
  s.ceas(505_000);
  assert.equal(s.motor.timp(), 75_000);
});

test("Oprit cât încă se închide fraza din pauză: ceasul stă la ora apăsării, nu la ora opririi efective", async () => {
  const s = scena({ baza: 60_000, pauzaAmanata: true });
  s.ceas(1000);
  await s.motor.porneste({ captura: s.captura });
  s.ceas(11_000);
  s.motor.pauza(true);
  await liniste();
  s.ceas(15_000);
  const o = s.motor.opreste(); // 74 s de ședință
  s.ceas(30_000); // fraza se închide abia acum
  s.fluxuri[0].pauzaInCurs!.ok();
  await o;
  assert.equal(s.motor.timp(), 74_000);
});

test("Durata pauzei curge din clipa intrării în pauză și se golește la Reia și la oprire", async () => {
  const s = scena();
  await s.motor.porneste({ captura: s.captura });
  s.ceas(5000);
  assert.equal(s.motor.durataPauzei(), 0, "în afara pauzei");
  s.motor.pauza(true);
  await liniste();
  s.ceas(65_000);
  assert.equal(s.motor.durataPauzei(), 60_000);
  s.motor.pauza(false);
  await liniste();
  assert.equal(s.motor.durataPauzei(), 0, "după Reia");
  s.ceas(70_000);
  s.motor.pauza(true);
  await liniste();
  s.ceas(100_000);
  assert.equal(s.motor.durataPauzei(), 30_000, "o pauză nouă se numără de la capăt");
  await s.motor.opreste();
  assert.equal(s.motor.durataPauzei(), 0, "după oprire");
});

test("La preluare, rularea nouă vine după rulările celeilalte file, iar ceasul pornește de la durata de pe server", async () => {
  const s = scena({ baza: 30_000 });
  const rulari = [
    { r: 1, start_ms: 0 },
    { r: 2, start_ms: 60_000 },
  ];
  s.motor.cunoasteSedinta({ rulari, durata_ms: 600_000 });
  s.motor.cunoasteSedinta({ rulari: [rulari[1]], durata_ms: 500_000 }); // ce știe deja nu se dublează și nu dă ceasul înapoi
  await s.motor.porneste({ captura: s.captura });
  assert.deepEqual(
    s.motor.rulari.map((x) => x.r),
    [1, 2, 3]
  );
  assert.equal(s.motor.timp(), 600_000);
});

test("Secundele Soniox se adună peste opriri și porniri", async () => {
  const s = scena({ soniox: { live: 100, traducere: 50, invitati: 7 } });
  await s.motor.porneste({ captura: s.captura });
  for (let i = 0; i < 30; i++) s.captura.sunet();
  s.fire[0].sec = 4;
  const rot = (x: { live: number; traducere: number; invitati: number }) => ({
    live: Math.round(x.live * 10) / 10,
    traducere: Math.round(x.traducere * 10) / 10,
    invitati: Math.round(x.invitati * 10) / 10,
  });
  assert.deepEqual(rot(s.motor.secundeSoniox()), { live: 103, traducere: 53, invitati: 11 });
  await s.motor.opreste();
  assert.deepEqual(rot(s.motor.secundeSoniox()), { live: 103, traducere: 53, invitati: 11 });
  await s.motor.porneste();
  for (let i = 0; i < 20; i++) s.capturi[0].sunet();
  assert.deepEqual(rot(s.motor.secundeSoniox()), { live: 105, traducere: 55, invitati: 11 });
});

test("Cheia nu vine: totul se oprește, pagina află eroarea și se poate porni din nou", async () => {
  const s = scena({ cheieAmanata: true });
  const p = s.motor.porneste({ captura: s.captura });
  await liniste();
  s.chei[0].nu(new Error("Creditul Soniox s-a terminat"));
  assert.equal(await p, false);
  assert.equal(s.motor.stare, "oprit");
  assert.equal(s.motor.dorit, "oprit");
  assert.equal(s.captura.oprita, true);
  assert.deepEqual(s.erori, ["Creditul Soniox s-a terminat"]);
  const p2 = s.motor.porneste();
  await liniste();
  s.chei[1].ok(CHEIE);
  assert.equal(await p2, true);
  assert.equal(s.motor.stare, "live");
});

test("Continuarea: „inainte” rulează după sunet și înaintea cheii; dacă eșuează, captura nouă se oprește", async () => {
  const s = scena();
  const p = s.motor.porneste({
    inainte: async () => {
      s.jurnal.push("inainte");
      throw new Error("Ședința nu e oprită pentru moment.");
    },
    mesajEroare: "Ședința nu a putut continua",
  });
  assert.equal(await p, false);
  assert.ok(s.jurnal.indexOf("noua:porneste") < s.jurnal.indexOf("inainte"));
  assert.equal(s.jurnal.includes("cheie"), false, "nicio cheie Soniox");
  assert.equal(s.capturi[0].oprita, true);
  assert.deepEqual(s.erori, ["Ședința nu e oprită pentru moment."]);

  const s2 = scena();
  assert.equal(await s2.motor.porneste({ inainte: async () => void s2.jurnal.push("inainte") }), true);
  assert.ok(s2.jurnal.indexOf("noua:porneste") < s2.jurnal.indexOf("inainte") && s2.jurnal.indexOf("inainte") < s2.jurnal.indexOf("cheie"));
});

test("Rotirea de 2 ore: înregistrare nouă; în pauză nu pornește nimic, iar după Reia una singură", async () => {
  const s = scena();
  await s.motor.porneste({ captura: s.captura });
  assert.equal(s.rotiri.length, 1);
  s.rotiri[0]();
  await liniste();
  assert.equal(s.captura.inregistrari, 2, "rotirea pornește o rulare nouă");
  const rotire = s.rotiri[0];
  s.motor.pauza(true);
  await liniste();
  assert.equal(s.rotiri.length, 0, "pauza anulează rotirea");
  rotire(); // ceasul a apucat să sune
  await liniste();
  assert.equal(s.captura.inregistrari, 2, "nimic în pauză");
  s.motor.pauza(false);
  await liniste();
  assert.equal(s.captura.inregistrari, 3, "o singură rulare după Reia");
});

test("Bucățile înregistrării urcă pe rând; una refuzată de server (de exemplu 409) se anunță după 4 încercări", async () => {
  let incercari = 0;
  const s = scena({
    incarcare: async (_r, parte) => {
      if (parte === 1) {
        incercari++;
        throw Object.assign(new Error("Ședința nu e pornită."), { status: 409 });
      }
    },
  });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  s.captura.bucata();
  s.captura.bucata();
  await s.motor.asteaptaIncarcarea();
  assert.equal(incercari, 4);
  assert.deepEqual(s.pierdute, [30_000]);
  assert.equal(s.motor.bucatiLocale(1)?.length, 3);
});

test("O bucată care nu urcă din lipsă de rețea (sau cu serverul căzut) se reîncearcă până urcă: nu se pierde", async () => {
  let incercari = 0;
  const s = scena({
    incarcare: async (_r, parte) => {
      if (parte !== 1) return;
      incercari++;
      if (incercari <= 8) throw new TypeError("Failed to fetch");
      if (incercari <= 12) throw Object.assign(new Error("Eroare server (502)"), { status: 502 });
    },
  });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  s.captura.bucata();
  s.captura.bucata();
  await s.motor.asteaptaIncarcarea();
  assert.equal(incercari, 13, "a urcat la a 13-a încercare");
  assert.deepEqual(s.pierdute, [], "nicio bucată anunțată pierdută");
  assert.deepEqual(s.incarcari, [true, false], "pagina află că înregistrarea așteaptă conexiunea, apoi că a urcat");
});

test("Fiecare bucată se scrie pe disc înainte să urce și pleacă de acolo după ce a urcat sau după ce serverul a refuzat-o de tot", async () => {
  const s = scena({
    incarcare: async (_r, parte) => {
      if (parte === 1) throw Object.assign(new Error("Ședința nu e pornită."), { status: 409 });
    },
  });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  s.captura.bucata();
  s.captura.bucata();
  await s.motor.asteaptaIncarcarea();
  assert.deepEqual(s.ordine, [
    "disc+ r1-0",
    "disc+ r1-1",
    "disc+ r1-2",
    "urcat r1-0",
    "disc- r1-0",
    "disc- r1-1",
    "urcat r1-2",
    "disc- r1-2",
  ]);
  assert.equal(s.disc.size, 0, "pe disc nu rămâne nimic");
  assert.deepEqual(s.pierdute, [30_000]);
});

test("O bucată pleacă de pe disc abia după ce scrierea ei s-a terminat, chiar dacă a urcat mai repede", async () => {
  const scriere = amanat();
  const s = scena({ pastreaza: () => scriere.p });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  await liniste();
  assert.deepEqual(s.ordine, ["disc+ r1-0", "urcat r1-0"]);
  scriere.ok();
  await liniste();
  assert.deepEqual(s.ordine, ["disc+ r1-0", "urcat r1-0", "disc- r1-0"]);
});

test("O scriere pe disc care nu se mai termină nu ține pe loc urcarea: bucățile de după urcă, iar oprirea nu așteaptă discul", async () => {
  let scrieri = 0;
  const s = scena({ pastreaza: () => (scrieri++ === 0 ? new Promise<void>(() => {}) : Promise.resolve()) });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  s.captura.bucata();
  const gata = await Promise.race([
    s.motor.asteaptaIncarcarea().then(() => true),
    new Promise<boolean>((ok) => setTimeout(() => ok(false), 200)),
  ]);
  assert.equal(gata, true, "urcarea s-a încheiat");
  await liniste();
  assert.deepEqual(s.urcate, ["r1-0", "r1-1"]);
  assert.deepEqual(s.sterse, ["r1-1"], "pleacă de pe disc doar bucata a cărei scriere s-a terminat");
});

test("O bucată care nu se poate scrie pe disc (browser fără loc sau fără IndexedDB) urcă oricum, fără eroare în pagină", async () => {
  const s = scena({ pastreaza: () => Promise.reject(new Error("QuotaExceededError")) });
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  s.captura.bucata();
  await s.motor.asteaptaIncarcarea();
  assert.deepEqual(s.urcate, ["r1-0", "r1-1"]);
  assert.deepEqual(s.erori, []);
  assert.deepEqual(s.pierdute, []);
});

test("Bucățile rămase de la o pagină de dinainte urcă în rularea filei care le-a înregistrat, apoi pleacă de pe disc; o rulare nouă vine după ele", async () => {
  const s = scena();
  void s.motor.urcaRamase([
    { r: 1, parte: 1, start_ms: 0, bucata: new Blob(["a"]), fila: "A" },
    { r: 2, parte: 0, start_ms: 45_000, bucata: new Blob(["b"]), fila: "A" },
  ]);
  await s.motor.porneste({ captura: s.captura });
  s.captura.bucata();
  await s.motor.asteaptaIncarcarea();
  assert.deepEqual(s.urcate, ["r1-1@A", "r2-0@A", "r3-0"], "întâi cele rămase, cu fila lor; rularea nouă e a 3-a");
  assert.deepEqual(s.sterse, ["r1-1", "r2-0", "r3-0"]);
  assert.deepEqual(
    s.motor.rulari.map((x) => [x.r, x.start_ms]),
    [
      [1, 0],
      [2, 45_000],
      [3, 0],
    ]
  );
  assert.deepEqual(s.ramase, [2, 1, 0], "pagina vede câte mai sunt de urcat");
});

test("Bucățile rămase urmează aceeași regulă: fără rețea se reîncearcă până urcă, iar una refuzată de server se anunță pierdută și pleacă de pe disc", async () => {
  let incercari = 0;
  const s = scena({
    incarcare: async (_r, parte) => {
      if (parte === 0 && ++incercari <= 3) throw new TypeError("Failed to fetch");
      if (parte === 1) throw Object.assign(new Error("Ședința a fost deja încheiată."), { status: 409 });
    },
  });
  await s.motor.urcaRamase([
    { r: 1, parte: 0, start_ms: 60_000, bucata: new Blob(["a"]), fila: "A" },
    { r: 1, parte: 1, start_ms: 60_000, bucata: new Blob(["b"]), fila: "A" },
  ]);
  assert.equal(incercari, 4);
  assert.deepEqual(s.urcate, ["r1-0@A"]);
  assert.deepEqual(s.incarcari, [true, false]);
  assert.deepEqual(s.pierdute, [90_000]);
  assert.deepEqual(s.sterse, ["r1-0", "r1-1"]);
  assert.deepEqual(s.ramase, [2, 1, 0]);
});

test("O bucată rămasă găsită de două ori (la deschidere, apoi la reluare sau la finalizare) urcă o singură dată", async () => {
  const s = scena();
  const a = { r: 1, parte: 0, start_ms: 0, bucata: new Blob(["a"]), fila: "A" };
  const b = { r: 1, parte: 1, start_ms: 0, bucata: new Blob(["b"]), fila: "A" };
  void s.motor.urcaRamase([a]);
  await s.motor.urcaRamase([a, b]);
  await s.motor.urcaRamase([a, b]);
  assert.deepEqual(s.urcate, ["r1-0@A", "r1-1@A"]);
  assert.deepEqual(s.ramase, [1, 2, 1, 0], "pagina vede câte mai sunt de urcat, din toate citirile");
});

test("Fără bucăți rămase, pagina nu află nimic", async () => {
  const s = scena();
  await s.motor.urcaRamase([]);
  assert.deepEqual(s.ramase, []);
});

test("Schimbarea limbii ajunge la flux și la firele invitaților; o pornire ulterioară o folosește", async () => {
  const s = scena();
  await s.motor.porneste({ captura: s.captura });
  s.motor.schimbaLimba("en");
  assert.deepEqual(s.fluxuri[0].schimbari.at(-1), { language_hints: ["en", "tr", "ro"] });
  assert.deepEqual(s.fire[0].hints.at(-1), ["en", "tr", "ro"]);
  await s.motor.opreste();
  await s.motor.porneste();
  assert.deepEqual(s.fluxuri[1].config.language_hints, ["en", "tr", "ro"]);
});

test("Recunoașterea vorbitorilor ajunge la fiecare flux pornit, aceeași peste opriri și porniri", async () => {
  const nimic = () => {};
  const rec: LegaturaFlux = { leaga: nimic, pcm: nimic, token: nimic, codNou: nimic, inchide: nimic, opreste: nimic };
  const s = scena({ recunoastere: rec });
  await s.motor.porneste({ captura: s.captura });
  await s.motor.opreste();
  await s.motor.porneste();
  assert.equal(s.fluxuri.length, 2);
  assert.ok(
    s.fluxuri.every((f) => f.opt.recunoastere === rec),
    "banca de voci și recunoașterea trec de la un flux la următorul"
  );
});
