// Invitația pe email pentru traducerea live (lib/asistent/invitatieEmail.ts): adresele scrise sau lipite
// de gazdă, mesajul în trei limbi cu linkul ședinței, adresa mailto: pe care o deschide Outlook și
// deschiderea ei dintr-un iframe ascuns (un link obișnuit pornește în ședința live „Părăsești site-ul?”).
// Rulare: npm test
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { adresaMailto, adreseEmail, deschideEmail, invitatieEmail, PASTRARE_IFRAME_MS } from "../lib/asistent/invitatieEmail.ts";

const LINK = "https://ai-tools-web-three.vercel.app/live#s=a1b2c3d4e5f6&c=Zx9_Qp-2LmN8rT4vWy6Ab3Cd5Ef7Gh1J";

/** Parametrii din adresa mailto:, decodați cum îi decodează aplicația de email. */
function parametri(url: string): Record<string, string> {
  const q = url.slice(url.indexOf("?") + 1);
  return Object.fromEntries(
    q.split("&").map((p) => {
      const [k, v] = p.split("=");
      return [k, decodeURIComponent(v)];
    })
  );
}

test("adresele se iau din orice listă scrisă sau lipită din Outlook: virgulă, punct și virgulă, rând nou, „Nume <adresă>”", () => {
  const r = adreseEmail("ion.popescu@firma.ro, Ayşe Yılmaz <ayse.yilmaz@ornek.com.tr>; john@example.com\nmehmet@ornek.com.tr  maria@firma.ro");
  assert.deepEqual(r.bune, ["ion.popescu@firma.ro", "ayse.yilmaz@ornek.com.tr", "john@example.com", "mehmet@ornek.com.tr", "maria@firma.ro"]);
  assert.deepEqual(r.gresite, []);
});

test("o adresă repetată intră o singură dată, cu forma în care a fost scrisă prima oară", () => {
  const r = adreseEmail("Ion@Firma.ro; ion@firma.ro, ION@FIRMA.RO");
  assert.deepEqual(r.bune, ["Ion@Firma.ro"]);
});

test("ce nu e o adresă întreagă e arătat gazdei, nu ghicit: fără domeniu, doar un nume, litere din afara ASCII", () => {
  const r = adreseEmail("ion@firma, Ion Popescu, ayşe@ornek.com.tr, bun@firma.ro");
  assert.deepEqual(r.bune, ["bun@firma.ro"]);
  assert.deepEqual(r.gresite, ["ion@firma", "Ion Popescu", "ayşe@ornek.com.tr"]);
});

test("un punct la final sau „mailto:” în față nu strică adresa; câmpul gol nu dă nimic", () => {
  assert.deepEqual(adreseEmail("mailto:ion@firma.ro.").bune, ["ion@firma.ro"]);
  assert.deepEqual(adreseEmail("  ,; \n "), { bune: [], gresite: [] });
});

test("subiectul spune ce e, în trei limbi, cu partenerul și subiectul ședinței; fără subiect nu rămâne un separator în gol", () => {
  const m = invitatieEmail({ link: LINK, partener: "Örnek Gıda A.Ş.", subiect: "Fluxul de aprobare" });
  assert.equal(m.subiect, "Traducere live / Live translation / Canlı çeviri · Örnek Gıda A.Ş. · Fluxul de aprobare");
  assert.equal(invitatieEmail({ link: LINK, partener: "Örnek Gıda A.Ş.", subiect: "  " }).subiect, "Traducere live / Live translation / Canlı çeviri · Örnek Gıda A.Ş.");
});

test("corpul are linkul pe rândul lui, sus, și câte un rând în română, engleză și turcă, cu rânduri noi CRLF", () => {
  const { corp } = invitatieEmail({ link: LINK, partener: "Örnek Gıda A.Ş.", subiect: "Fluxul de aprobare" });
  const randuri = corp.split("\r\n");
  assert.equal(randuri[0], "Bună ziua / Hello / Merhaba,");
  assert.equal(randuri[2], LINK);
  assert.ok(randuri.some((r) => r.startsWith("RO: ") && r.includes("Nu aveți nevoie de cont")));
  assert.ok(randuri.some((r) => r.startsWith("EN: ") && r.includes("No account needed")));
  assert.ok(randuri.some((r) => r.startsWith("TR: ") && r.includes("Hesap gerekmez")));
  assert.ok(!corp.replace(/\r\n/g, "").includes("\n"), "doar CRLF");
});

test("adresa mailto: are adresele separate cu „;” (Outlook), iar subiectul și corpul ajung întregi, cu linkul neatins", () => {
  const m = invitatieEmail({ link: LINK, partener: "Örnek Gıda A.Ş.", subiect: "Fluxul de aprobare" });
  const url = adresaMailto(["ion.popescu@firma.ro", "john@example.com"], m);
  assert.ok(url.startsWith("mailto:ion.popescu@firma.ro;john@example.com?subject="), url.slice(0, 80));
  const p = parametri(url);
  assert.deepEqual(Object.keys(p), ["subject", "body"], "„#”, „&” și „=” din link nu rup parametrii");
  assert.equal(p.subject, m.subiect);
  assert.equal(p.body, m.corp);
  assert.ok(p.body.includes(LINK));
  assert.ok(!url.includes("+") && !url.includes(" "), "spațiile sunt %20, nu „+”");
});

test("un „+” dintr-o adresă rămâne „+” (codat), nu devine spațiu", () => {
  const url = adresaMailto(["ion+traducere@firma.ro"], { subiect: "s", corp: "c" });
  assert.ok(url.startsWith("mailto:ion%2Btraducere@firma.ro?"), url);
  assert.equal(decodeURIComponent(url.slice(7, url.indexOf("?"))), "ion+traducere@firma.ro");
});

test("cu 20 de adrese (sala plină) adresa rămâne sub 2000 de caractere, cât duc aplicațiile de email", () => {
  const m = invitatieEmail({ link: LINK, partener: "Örnek Gıda Sanayi ve Ticaret A.Ş.", subiect: "Fluxul de aprobare a achizițiilor și depozitele" });
  const adrese = Array.from({ length: 20 }, (_, i) => `prenume.nume${String(i).padStart(2, "0")}@ornekgida.com.tr`);
  const url = adresaMailto(adrese, m);
  assert.ok(url.length < 2000, `${url.length} caractere`);
});

test("se deschide dintr-un iframe ascuns, nu prin adresa paginii, și iframe-ul pleacă după o vreme", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const puse: { style: { display: string }; src: string; scos: boolean; remove: () => void }[] = [];
    const doc = {
      createElement: (tag: string) => {
        assert.equal(tag, "iframe");
        const f = { style: { display: "" }, src: "", scos: false, remove: () => (f.scos = true) };
        return f;
      },
      body: { appendChild: (f: (typeof puse)[number]) => puse.push(f) },
    };
    deschideEmail("mailto:ion@firma.ro?subject=s&body=c", doc as unknown as Document);
    assert.equal(puse.length, 1);
    assert.equal(puse[0].style.display, "none");
    assert.equal(puse[0].src, "mailto:ion@firma.ro?subject=s&body=c");
    mock.timers.tick(PASTRARE_IFRAME_MS - 1);
    assert.equal(puse[0].scos, false, "Chrome are nevoie de iframe cât pornește aplicația");
    mock.timers.tick(1);
    assert.equal(puse[0].scos, true);
  } finally {
    mock.timers.reset();
  }
});
