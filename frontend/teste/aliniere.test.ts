// Unde ajunge fiecare bucată de traducere, pe asamblorul adevărat (frontend/lib/asistent/segmente.ts).
// Soniox: tokenii de traducere n-au ore, „sunt generați după tokenii vorbiți și urmează aceeași
// ordine”, bucată cu bucată. Testele trimit fluxul în ordinea aceea: cuvintele, apoi traducerea lor.
// Rulare: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { Asamblor } from "../lib/asistent/segmente.ts";

type Seg = { n: number; v: string; limba: string; text: string; trad?: string };

function sedinta(tinta = "ro") {
  const segmente: Seg[] = [];
  const a = new Asamblor(0, {
    segment: (s: Seg) => segmente.push(s),
    traducereActualizata: () => {},
    sursa: () => "",
    subiect: () => "",
    tinta: () => tinta,
  });
  /** Cuvintele unei fraze, câte unul la 400 ms. Întoarce ora la care s-a terminat. */
  const spune = (v: string, limba: string, text: string, start: number): number => {
    const cuvinte = text.split(" ");
    cuvinte.forEach((w, k) =>
      a.token({ text: " " + w, start: start + k * 400, end: start + k * 400 + 350, conf: 0.95, v, limba })
    );
    return start + cuvinte.length * 400;
  };
  /** Cuvinte cu limba fiecăruia (Soniox etichetează uneori un termen englez în vorbirea turcă). */
  const spuneAmestecat = (v: string, cuvinte: [string, string][], start: number): number => {
    cuvinte.forEach(([w, limba], k) =>
      a.token({ text: " " + w, start: start + k * 400, end: start + k * 400 + 350, conf: 0.95, v, limba })
    );
    return start + cuvinte.length * 400;
  };
  const tradus = (inceput: string) => {
    const s = segmente.find((x) => x.text.startsWith(inceput));
    assert.ok(s, `nu există rândul „${inceput}…”`);
    return (s.trad ?? "").trim();
  };
  return { a, segmente, spune, spuneAmestecat, tradus };
}

const TURC_CU_TERMEN_ENGLEZ: [string, string][] = [
  ["Bu", "tr"], ["workflow", "en"], ["onay", "tr"], ["için", "tr"], ["kullanılıyor", "tr"],
];

test("un termen englez în vorbirea turcă nu trage după el traducerea englezului care vorbește mai târziu", () => {
  const { a, spune, spuneAmestecat, tradus } = sedinta();
  const t = spuneAmestecat("V1", TURC_CU_TERMEN_ENGLEZ, 0);
  a.traducere(" Acest workflow este folosit pentru aprobare.", "tr");
  spune("V3", "en", "Can we change the approval limits", t + 300);
  a.traducere(" Putem schimba limitele de aprobare?", "en");
  a.inchide();
  assert.equal(tradus("Bu"), "Acest workflow este folosit pentru aprobare.");
  assert.equal(tradus("Can"), "Putem schimba limitele de aprobare?");
});

test("englezul care intervine înainte de traducerea turcului își primește traducerea pe rândul lui", () => {
  const { a, spune, spuneAmestecat, tradus } = sedinta();
  const t = spuneAmestecat("V1", TURC_CU_TERMEN_ENGLEZ, 0);
  spune("V3", "en", "Can we change the approval limits", t + 300);
  a.traducere(" Acest workflow este folosit pentru aprobare.", "tr");
  a.traducere(" Putem schimba limitele de aprobare?", "en");
  a.inchide();
  assert.equal(tradus("Bu"), "Acest workflow este folosit pentru aprobare.");
  assert.equal(tradus("Can"), "Putem schimba limitele de aprobare?");
});

test("o traducere peste două rânduri rămâne pe primul; următoarea începe pe rândul ei", () => {
  const { a, segmente, spune, tradus } = sedinta();
  let t = spune("V1", "tr", "Şimdi satın alma sürecini anlatayım yani önce departman bir talep oluşturuyor", 0);
  t = spune("V1", "tr", "ve bu talep sistemde yöneticinin onayına gidiyor", t + 1500); // pauză: rând nou
  a.traducere(" Acum vă explic procesul de achiziție: mai întâi departamentul creează o cerere, iar cererea ajunge la aprobarea managerului.", "tr");
  t = spune("V1", "tr", "Onaylandıktan sonra satın alma departmanı teklifleri topluyor", t + 3000);
  a.traducere(" După aprobare, achizițiile colectează ofertele.", "tr");
  spune("V1", "tr", "En iyi teklifi seçip siparişi gönderiyor", t + 2000);
  a.traducere(" Alege cea mai bună ofertă și trimite comanda.", "tr");
  a.inchide();
  assert.equal(segmente.length, 4);
  assert.match(tradus("Şimdi"), /^Acum vă explic/);
  assert.equal(tradus("ve bu"), "", "rândul continuat rămâne gol: traducerea lui e cumulată mai sus");
  assert.equal(tradus("Onaylandıktan"), "După aprobare, achizițiile colectează ofertele.");
  assert.equal(tradus("En iyi"), "Alege cea mai bună ofertă și trimite comanda.");
});

test("o traducere mai scurtă decât originalul nu ține pe loc rândurile următoare", () => {
  const { a, spune, tradus } = sedinta();
  let t = spune("V1", "tr", "Ee şimdi şey yani bu konuyu daha önce de konuşmuştuk aslında ama ee tekrar etmek istiyorum çünkü önemli", 0);
  a.traducere(" Am mai discutat subiectul, dar vreau să-l repet, e important.", "tr");
  t = spune("V1", "tr", "Muhasebe her ay kapanışı yapıyor", t + 2000);
  a.traducere(" Contabilitatea face închiderea lunară.", "tr");
  spune("V1", "tr", "Sonra raporlar yönetime gidiyor", t + 2000);
  a.traducere(" Apoi rapoartele merg la conducere.", "tr");
  a.inchide();
  assert.equal(tradus("Ee şimdi"), "Am mai discutat subiectul, dar vreau să-l repet, e important.");
  assert.equal(tradus("Muhasebe"), "Contabilitatea face închiderea lunară.");
  assert.equal(tradus("Sonra"), "Apoi rapoartele merg la conducere.");
});

test("fără limba sursă, aceeași regulă: traducerea începe pe rândul de unde începe vorbirea ei", () => {
  const { a, spune, tradus } = sedinta();
  let t = spune("V1", "tr", "Ee şimdi şey yani bu konuyu daha önce de konuşmuştuk aslında ama ee tekrar etmek istiyorum çünkü önemli", 0);
  a.traducere(" Am mai discutat subiectul, dar vreau să-l repet, e important.");
  t = spune("V1", "tr", "Muhasebe her ay kapanışı yapıyor", t + 2000);
  a.traducere(" Contabilitatea face închiderea lunară.");
  spune("V1", "tr", "Sonra raporlar yönetime gidiyor", t + 2000);
  a.traducere(" Apoi rapoartele merg la conducere.");
  a.inchide();
  assert.equal(tradus("Muhasebe"), "Contabilitatea face închiderea lunară.");
  assert.equal(tradus("Sonra"), "Apoi rapoartele merg la conducere.");
});

test("traducerea turcului nu ajunge pe rândul românului care intră peste el", () => {
  const { a, spune, tradus } = sedinta();
  let t = spune("V1", "tr", "Elli bin liranın üstü genel müdüre gidiyor", 0);
  t = spune("V2", "ro", "Da, notez.", t + 200);
  a.traducere(" Peste cincizeci de mii de lire merge la directorul general.", "tr");
  spune("V1", "tr", "Altında ise bölüm müdürü onaylıyor", t + 300);
  a.traducere(" Sub această sumă aprobă directorul de departament.", "tr");
  a.inchide();
  assert.equal(tradus("Elli"), "Peste cincizeci de mii de lire merge la directorul general.");
  assert.equal(tradus("Da,"), "");
  assert.equal(tradus("Altında"), "Sub această sumă aprobă directorul de departament.");
});

test("o bucată de traducere sosită în mai multe mesaje rămâne pe același rând", () => {
  const { a, spune, tradus } = sedinta();
  const t = spune("V1", "tr", "Bu ay stok sayımı yapacağız", 0);
  a.traducere(" Luna aceasta", "tr");
  a.traducere(" vom face", "tr");
  a.traducere(" inventarul.", "tr");
  spune("V1", "tr", "Depo sorumlusu listeyi hazırlıyor", t + 2000);
  a.traducere(" Responsabilul depozitului pregătește lista.", "tr");
  a.inchide();
  assert.equal(tradus("Bu ay"), "Luna aceasta vom face inventarul.");
  assert.equal(tradus("Depo"), "Responsabilul depozitului pregătește lista.");
});

test("două limbi sursă: fiecare traducere la rândul limbii ei", () => {
  const { a, spune, tradus } = sedinta();
  const t = spune("V1", "tr", "Sipariş onayı mobil uygulamadan da yapılabilir mi", 0);
  spune("V3", "en", "Yes, the mobile app supports approvals", t + 300);
  a.traducere(" Aprobarea comenzii se poate face și din aplicația mobilă?", "tr");
  a.traducere(" Da, aplicația mobilă permite aprobările.", "en");
  a.inchide();
  assert.equal(tradus("Sipariş"), "Aprobarea comenzii se poate face și din aplicația mobilă?");
  assert.equal(tradus("Yes,"), "Da, aplicația mobilă permite aprobările.");
});
