"use client";
// Traducere live pentru invitați: pagina deschisă din linkul ședinței (/live#s=<ședința>&c=<cod>), fără
// cont. Invitatul își scrie numele (opțional), își alege limba și vede frazele traduse în ea, la o
// secundă-două după gazdă. Cu „două limbi” pagina se împarte în două coloane, fiecare cu limba ei (de
// exemplu turca pentru un coleg și engleza pentru altul); pe telefon coloanele stau una sub alta. Nu
// vede asistentul, agenda sau minuta, iar alegerea lui nu schimbă ce văd ceilalți. Pagina vorbește în
// limba primei coloane, iar fiecare coloană în limba ei: invitații pot fi din Turcia sau de oriunde.
// Pe server nu rămâne nimic despre invitat după ședință; numele și id-ul primit stau doar în tab
// (sessionStorage), ca o reîncărcare a paginii să nu ceară din nou numele. Limbile alese și „două
// limbi” le ține minte dispozitivul (localStorage).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Bifa, Buton, Comutator, Mesaj } from "@/components/asistent/ui";
import { EroareFir, invitat, type DespreLink } from "@/lib/asistent/fir";
import { aDouaLimba, alegeInColoana, limbiCerute } from "@/lib/asistent/limbiInvitat";
import { LIMBI, NUME_LIMBA, hms, type DeschisFir, type Limba, type LinieFir, type RaspunsFirInvitat } from "@/lib/asistent/tipuri";

const CITIRE_MS = 1000;
const CHEIE_LIMBA = "traducere-live-limba";
const CHEIE_LIMBA2 = "traducere-live-limba2";
const CHEIE_DOUA = "traducere-live-doua";
const MARIMI = { m: "text-base", l: "text-lg", xl: "text-2xl" } as const;
type Marime = keyof typeof MARIMI;

type Problema = "linkLipsa" | "linkNevalabil" | "scos" | "nepornita" | "plina" | "conexiune";

const TEXT = {
  ro: {
    titlu: "Traducere live",
    gazda: "Gazda",
    numele: "Numele tău (opțional)",
    numeExemplu: "ex. Ayşe Yılmaz",
    citesc: "Citesc în",
    douaLimbi: "două limbi",
    intra: "Intră",
    intru: "Intru…",
    explicatie: "Vezi traducerea ședinței în limba aleasă, de când intri. Ce alegi tu nu schimbă ce văd ceilalți.",
    verific: "Verific linkul…",
    linkLipsa: "Linkul nu e complet. Deschide-l din nou, exact cum l-ai primit.",
    linkNevalabil: "Linkul nu mai e valabil. Cere-i gazdei unul nou.",
    scos: "Gazda te-a scos din ședință.",
    nepornita: "Ședința nu e pornită acum. Încerc din nou peste câteva secunde…",
    plina: "Sala e plină: cel mult 20 de invitați urmăresc traducerea. Încerc din nou…",
    conexiune: "Conexiunea s-a întrerupt. Reîncerc…",
    incheiata: "Ședința s-a încheiat. Mulțumim!",
    pauza: "Gazda a pus ședința pe pauză.",
    asteptare: "Aștept gazda: ședința nu transmite acum.",
    gazdaTacuta: "Gazda nu mai transmite de câteva secunde (conexiunea ei). Textul continuă când revine.",
    pornesc: (l: string) => `Pornesc traducerea în ${l}… durează câteva secunde.`,
    gol: (l: string) =>
      `Textul apare aici, în ${l}, de când ai intrat. Frazele spuse deja în ${l} apar așa cum au fost spuse.`,
    original: "și originalul",
    laZi: "↓ La zi",
    iesi: "Ieși",
    acum: "acum",
    limbi: { tr: "turcă", en: "engleză", ro: "română" } as Record<Limba, string>,
  },
  en: {
    titlu: "Live translation",
    gazda: "Organizer",
    numele: "Your name (optional)",
    numeExemplu: "e.g. John Smith",
    citesc: "Read in",
    douaLimbi: "two languages",
    intra: "Join",
    intru: "Joining…",
    explicatie:
      "You see the meeting's translation in the language you choose, from the moment you join. Your choice does not change what others see.",
    verific: "Checking the link…",
    linkLipsa: "The link is incomplete. Open it again exactly as you received it.",
    linkNevalabil: "This link is no longer valid. Ask the organizer for a new one.",
    scos: "The organizer removed you from the meeting.",
    nepornita: "The meeting is not running right now. Trying again in a few seconds…",
    plina: "The room is full: at most 20 guests can follow the translation. Trying again…",
    conexiune: "Connection lost. Retrying…",
    incheiata: "The meeting has ended. Thank you!",
    pauza: "The organizer paused the meeting.",
    asteptare: "Waiting for the organizer: the meeting is not broadcasting right now.",
    gazdaTacuta: "The organizer's connection dropped a few seconds ago. The text continues when it comes back.",
    pornesc: (l: string) => `Starting the ${l} translation… this takes a few seconds.`,
    gol: (l: string) =>
      `The text appears here, in ${l}, from the moment you joined. Sentences already spoken in ${l} appear as they were said.`,
    original: "show the original",
    laZi: "↓ Latest",
    iesi: "Leave",
    acum: "now",
    limbi: { tr: "Turkish", en: "English", ro: "Romanian" } as Record<Limba, string>,
  },
  tr: {
    titlu: "Canlı çeviri",
    gazda: "Düzenleyen",
    numele: "Adınız (isteğe bağlı)",
    numeExemplu: "ör. Ayşe Yılmaz",
    citesc: "Dil",
    douaLimbi: "iki dil",
    intra: "Katıl",
    intru: "Katılınıyor…",
    explicatie:
      "Toplantının çevirisini seçtiğiniz dilde, katıldığınız andan itibaren görürsünüz. Seçiminiz diğer katılımcıların gördüğünü değiştirmez.",
    verific: "Bağlantı kontrol ediliyor…",
    linkLipsa: "Bağlantı eksik. Size gönderildiği şekliyle yeniden açın.",
    linkNevalabil: "Bu bağlantı artık geçerli değil. Düzenleyenden yeni bir bağlantı isteyin.",
    scos: "Düzenleyen sizi toplantıdan çıkardı.",
    nepornita: "Toplantı şu anda yayında değil. Birkaç saniye sonra tekrar deneniyor…",
    plina: "Salon dolu: çeviriyi en fazla 20 kişi izleyebilir. Tekrar deneniyor…",
    conexiune: "Bağlantı kesildi. Tekrar deneniyor…",
    incheiata: "Toplantı sona erdi. Teşekkürler!",
    pauza: "Düzenleyen toplantıyı duraklattı.",
    asteptare: "Düzenleyen bekleniyor: toplantı şu anda yayında değil.",
    gazdaTacuta: "Düzenleyenin bağlantısı birkaç saniyedir kesik. Bağlantı geri geldiğinde metin devam eder.",
    pornesc: (l: string) => `${l} çeviri başlatılıyor… birkaç saniye sürer.`,
    gol: (l: string) =>
      `Metin, katıldığınız andan itibaren burada ${l} olarak görünür. Zaten ${l} söylenen cümleler olduğu gibi görünür.`,
    original: "orijinalini de göster",
    laZi: "↓ En son",
    iesi: "Çık",
    acum: "şimdi",
    limbi: { tr: "Türkçe", en: "İngilizce", ro: "Rumence" } as Record<Limba, string>,
  },
};
type Texte = (typeof TEXT)["ro"];

type Cine = { id: string; nume: string; bilet: string };

// ── adresa și ce ține minte tabul ───────────────────────────────────────────

function abonareHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

function citesteAdresa(hash: string): { sid: string; cod: string } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const sid = p.get("s") ?? "";
  const cod = p.get("c") ?? "";
  return sid && cod ? { sid, cod } : null;
}

function dinDispozitiv(cheie: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(cheie);
  } catch {
    return null; // stocare blocată
  }
}

function peDispozitiv(cheie: string, valoare: string) {
  try {
    window.localStorage.setItem(cheie, valoare);
  } catch {
    // stocare blocată: alegerea ține cât e deschisă pagina
  }
}

function limbaImplicita(): Limba {
  if (typeof window === "undefined") return "en";
  const salvata = dinDispozitiv(CHEIE_LIMBA);
  if (salvata && (LIMBI as string[]).includes(salvata)) return salvata as Limba;
  const nav = navigator.language.slice(0, 2);
  return nav === "tr" ? "tr" : nav === "ro" ? "ro" : "en";
}

/** Limbile celor două coloane: prima e limba paginii; a doua se vede doar cu „două limbi”. */
function limbiImplicite(): [Limba, Limba] {
  const prima = limbaImplicita();
  return [prima, aDouaLimba(prima, dinDispozitiv(CHEIE_LIMBA2))];
}

const cheieTab = (sid: string) => `traducere-live:${sid}`;

function dinTab(sid: string): { id: string; nume: string } | null {
  try {
    const x = JSON.parse(window.sessionStorage.getItem(cheieTab(sid)) ?? "null");
    return x && typeof x.id === "string" ? { id: x.id, nume: String(x.nume ?? "") } : null;
  } catch {
    return null;
  }
}

function inTab(sid: string, x: { id: string; nume: string } | null) {
  try {
    if (x) window.sessionStorage.setItem(cheieTab(sid), JSON.stringify(x));
    else window.sessionStorage.removeItem(cheieTab(sid));
  } catch {
    // stocare blocată: la reîncărcare, invitatul își scrie din nou numele
  }
}

function problemaDin(e: unknown): Problema | "incheiata" | null {
  const status = e instanceof EroareFir ? e.status : 0;
  if (status === 403) return e instanceof Error && e.message.includes("scos") ? "scos" : "linkNevalabil";
  if (status === 410) return "incheiata";
  if (status === 404) return "nepornita";
  if (status === 429) return "plina";
  return status === 401 ? null : "conexiune";
}

// ── pagina ─────────────────────────────────────────────────────────────────

export default function TraducereInvitat() {
  // adresa se citește doar în browser: la randarea pe server (și la hidratare) pagina e goală
  const hash = useSyncExternalStore(abonareHash, () => window.location.hash, () => null);
  const adresa = useMemo(() => (hash === null ? undefined : citesteAdresa(hash)), [hash]);
  const [limbi, setLimbi] = useState<[Limba, Limba]>(limbiImplicite);
  const [doua, setDoua] = useState(() => dinDispozitiv(CHEIE_DOUA) === "1");
  const [cine, setCine] = useState<Cine | null | undefined>(undefined);
  const limba = limbi[0];
  const t = TEXT[limba];

  // coloanele nu arată niciodată aceeași limbă: limba celeilalte coloane le schimbă între ele (și
  // când a doua coloană e ascunsă, ca la deschiderea ei să nu repete prima)
  const alege = (coloana: 0 | 1, l: Limba) => {
    const noi = alegeInColoana(limbi, coloana, l);
    peDispozitiv(CHEIE_LIMBA, noi[0]);
    peDispozitiv(CHEIE_LIMBA2, noi[1]);
    setLimbi(noi);
  };
  const alegeDoua = (v: boolean) => {
    peDispozitiv(CHEIE_DOUA, v ? "1" : "0");
    setDoua(v);
  };

  if (adresa === undefined) return <div className="min-h-screen bg-[#f5f6fa]" />;
  // reîncărcarea paginii intră direct, cu numele și id-ul ținute de tab
  const intrat = cine === undefined && adresa ? dinTab(adresa.sid) : null;
  const curent = cine ?? (intrat ? { ...intrat, bilet: "" } : null);

  return (
    <div className="h-[100dvh] bg-[#f5f6fa] flex flex-col">
      <header className="bg-[#18257f] text-white px-4 py-2.5 flex items-center gap-3 shrink-0">
        <span className="text-lg" aria-hidden>
          🌐
        </span>
        <span className="font-bold text-sm">{t.titlu}</span>
      </header>
      {!adresa ? (
        <Centru>
          <Mesaj ton="eroare">{t.linkLipsa}</Mesaj>
        </Centru>
      ) : curent ? (
        <Traducere
          key={`${adresa.sid}:${curent.id}`}
          sid={adresa.sid}
          cod={adresa.cod}
          cine={curent}
          limbi={limbi}
          doua={doua}
          t={t}
          onAlege={alege}
          onDoua={alegeDoua}
          onIesi={() => {
            inTab(adresa.sid, null);
            setCine(null);
          }}
        />
      ) : (
        <Intrare
          sid={adresa.sid}
          cod={adresa.cod}
          limba={limba}
          t={t}
          onLimba={(l) => alege(0, l)}
          onIntrat={(c) => {
            inTab(adresa.sid, { id: c.id, nume: c.nume });
            setCine(c);
          }}
        />
      )}
    </div>
  );
}

function Centru({ children }: { children: React.ReactNode }) {
  return <main className="flex-1 overflow-y-auto flex items-start justify-center p-4 md:p-8">{children}</main>;
}

function AlegeLimba({ limba, onLimba, mare }: { limba: Limba; onLimba: (l: Limba) => void; mare?: boolean }) {
  if (!mare) return <Comutator<Limba> value={limba} optiuni={LIMBI.map((l) => [l, NUME_LIMBA[l]])} onChange={onLimba} />;
  return (
    <div className="grid grid-cols-3 gap-2">
      {LIMBI.map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => onLimba(l)}
          aria-pressed={limba === l}
          className={`rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors ${
            limba === l ? "bg-[#18257f] border-[#18257f] text-white" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
          }`}
        >
          {NUME_LIMBA[l]}
        </button>
      ))}
    </div>
  );
}

// ── intrarea: numele și limba ──────────────────────────────────────────────

function Intrare({
  sid,
  cod,
  limba,
  t,
  onLimba,
  onIntrat,
}: {
  sid: string;
  cod: string;
  limba: Limba;
  t: Texte;
  onLimba: (l: Limba) => void;
  onIntrat: (c: Cine) => void;
}) {
  const [despre, setDespre] = useState<DespreLink | null>(null);
  const [problema, setProblema] = useState<Problema | "incheiata" | null>(null);
  const [nume, setNume] = useState("");
  const [lucreaza, setLucreaza] = useState(false);
  const definitiv = problema === "linkNevalabil" || problema === "scos" || problema === "incheiata";

  useEffect(() => {
    let viu = true;
    let tm: ReturnType<typeof setTimeout> | null = null;
    const incearca = async () => {
      try {
        const d = await invitat.despre(sid, cod);
        if (!viu) return;
        setDespre(d);
        setProblema(null);
      } catch (e) {
        if (!viu) return;
        const p = problemaDin(e);
        setProblema(p);
        if (p === "nepornita" || p === "conexiune") tm = setTimeout(() => void incearca(), 5000);
      }
    };
    void incearca();
    return () => {
      viu = false;
      if (tm) clearTimeout(tm);
    };
  }, [sid, cod]);

  async function intra() {
    setLucreaza(true);
    try {
      const b = await invitat.intra(sid, cod, "", nume);
      onIntrat({ id: b.id, nume: b.nume, bilet: b.bilet });
    } catch (e) {
      setProblema(problemaDin(e));
      setLucreaza(false);
    }
  }

  return (
    <Centru>
      <form
        className="w-full max-w-md bg-white border border-[#e2e5f0] rounded-xl p-5 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (despre && !lucreaza) void intra();
        }}
      >
        {despre ? (
          <div>
            <div className="text-base font-bold text-[#18257f] leading-snug">{despre.titlu || t.titlu}</div>
            {despre.gazda && (
              <div className="text-xs text-slate-500 mt-0.5">
                {t.gazda}: {despre.gazda}
              </div>
            )}
          </div>
        ) : (
          !problema && <p className="text-sm text-slate-500">{t.verific}</p>
        )}
        {problema && <Mesaj ton={definitiv ? "eroare" : "atentie"}>{t[problema]}</Mesaj>}
        {!definitiv && (
          <>
            <p className="text-xs text-slate-500 leading-relaxed">{t.explicatie}</p>
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold text-slate-600">{t.citesc}</span>
              <AlegeLimba mare limba={limba} onLimba={onLimba} />
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold text-slate-600">{t.numele}</span>
              <input
                value={nume}
                maxLength={40}
                onChange={(e) => setNume(e.target.value)}
                placeholder={t.numeExemplu}
                autoComplete="name"
                className="border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-[#18257f]"
              />
            </label>
            <button
              type="submit"
              disabled={!despre || lucreaza}
              className="bg-[#18257f] hover:bg-[#131e66] text-white rounded-lg py-2.5 text-sm font-semibold disabled:opacity-40"
            >
              {lucreaza ? t.intru : t.intra}
            </button>
          </>
        )}
      </form>
    </Centru>
  );
}

// ── traducerea ─────────────────────────────────────────────────────────────

type Afisare = { principal: string; original: string; asteapta: boolean };

/** Ce vede invitatul dintr-o frază: traducerea în limba lui, sau fraza ca atare dacă e deja în ea. */
function afisare(x: { text: string; trad: string; limba: string }, limba: string): Afisare {
  if (x.limba === limba || (!x.trad && !x.limba)) return { principal: x.text, original: "", asteapta: false };
  return { principal: x.trad.trim() || x.text, original: x.text, asteapta: !x.trad.trim() };
}

/** Ce citește pagina dintr-o limbă: frazele închise, fraza deschisă și dacă gazda a pornit-o. */
type DateLimba = { linii: LinieFir[]; deschis: DeschisFir | null; pornita: boolean };
type FireLimbi = Partial<Record<Limba, DateLimba>>;
const FARA_LINII: LinieFir[] = [];

/** La încheiere, fraza deschisă dispare din fiecare coloană; textul rămâne. */
function faraDeschis(v: FireLimbi): FireLimbi {
  const noi: FireLimbi = {};
  for (const [l, d] of Object.entries(v) as [Limba, DateLimba][]) noi[l] = { ...d, deschis: null, pornita: false };
  return noi;
}

function Traducere({
  sid,
  cod,
  cine,
  limbi,
  doua,
  t,
  onAlege,
  onDoua,
  onIesi,
}: {
  sid: string;
  cod: string;
  cine: Cine;
  limbi: [Limba, Limba];
  doua: boolean;
  t: Texte;
  onAlege: (coloana: 0 | 1, l: Limba) => void;
  onDoua: (v: boolean) => void;
  onIesi: () => void;
}) {
  const [fire, setFire] = useState<FireLimbi>({});
  const [stare, setStare] = useState<Pick<RaspunsFirInvitat, "stare" | "gazda_activa"> | null>(null);
  const [titlu, setTitlu] = useState("");
  const [problema, setProblema] = useState<Problema | null>(null);
  const [cuOriginal, setCuOriginal] = useState(false);
  const [marime, setMarime] = useState<Marime>("l");
  const r = useRef({
    bilet: cine.bilet,
    id: cine.id,
    gen: 0,
    fire: new Map<Limba, { ver: number; linii: Map<number, LinieFir> }>(),
  });
  const aratate = limbiCerute(limbi, doua);
  const cheie = aratate.join(",");

  // biletul ține 10 minute; următorul se cere tot cu linkul, cu același id (rămâne același invitat)
  const intra = useCallback(async () => {
    const b = await invitat.intra(sid, cod, r.current.id, cine.nume);
    r.current.bilet = b.bilet;
    r.current.id = b.id;
    inTab(sid, { id: b.id, nume: b.nume });
    if (b.titlu) setTitlu(b.titlu);
  }, [sid, cod, cine.nume]);

  // citirea: o dată pe secundă, câte o cerere pentru fiecare limbă de pe ecran, cu același bilet. O
  // limbă care rămâne pe ecran își păstrează textul; una nouă (sau adusă înapoi) începe de la zero
  useEffect(() => {
    const x = r.current;
    const gen = ++x.gen;
    const pe = cheie.split(",") as Limba[];
    for (const l of [...x.fire.keys()]) if (!pe.includes(l)) x.fire.delete(l);
    for (const l of pe) if (!x.fire.has(l)) x.fire.set(l, { ver: 0, linii: new Map() });
    let tm: ReturnType<typeof setTimeout> | null = null;
    const urmatoarea = (ms: number) => {
      if (x.gen === gen) tm = setTimeout(() => void citeste(), ms);
    };
    const citeste = async () => {
      if (x.gen !== gen) return;
      try {
        if (!x.bilet) await intra();
        const raspunsuri = await Promise.all(pe.map((l) => invitat.citeste(sid, x.bilet, l, x.fire.get(l)!.ver, pe)));
        if (x.gen !== gen) return;
        const noi: FireLimbi = {};
        pe.forEach((l, i) => {
          const f = x.fire.get(l)!;
          const rasp = raspunsuri[i];
          for (const linie of rasp.linii) f.linii.set(linie.k, linie);
          f.ver = rasp.ver; // după o repornire a serverului, versiunea o ia de la capăt
          noi[l] = { linii: [...f.linii.values()].sort((a, b) => a.k - b.k), deschis: rasp.deschis, pornita: rasp.pornita };
        });
        const rasp = raspunsuri[0];
        setFire(noi);
        setStare({ stare: rasp.stare, gazda_activa: rasp.gazda_activa });
        if (rasp.titlu) setTitlu(rasp.titlu);
        setProblema(null);
        if (rasp.stare === "incheiata") return; // gata: textul rămâne pe ecran, cererile se opresc
        urmatoarea(CITIRE_MS);
      } catch (e) {
        if (x.gen !== gen) return;
        const p = problemaDin(e);
        if (p === null) {
          x.bilet = ""; // biletul a expirat sau serverul a repornit: altul, imediat
          return urmatoarea(300);
        }
        if (p === "incheiata") {
          setStare({ stare: "incheiata", gazda_activa: false });
          setFire(faraDeschis);
          setProblema(null);
          return;
        }
        setProblema(p);
        if (p === "nepornita") return urmatoarea(5000);
        if (p === "plina") return urmatoarea(10_000);
        if (p === "conexiune") return urmatoarea(3000);
        // link schimbat sau oprit, ori invitatul scos: nu mai are ce citi
      }
    };
    void citeste();
    return () => {
      x.gen += 1;
      if (tm) clearTimeout(tm);
    };
  }, [sid, cheie, intra]);

  const marimeText = MARIMI[marime];
  const definitiv = problema === "linkNevalabil" || problema === "scos";
  const transmite = !problema && stare?.stare === "live" && stare.gazda_activa;
  const coloana = (l: Limba, i: 0 | 1) => (
    <Coloana
      key={l}
      limba={l}
      date={fire[l]}
      transmite={transmite}
      marimeText={marimeText}
      cuOriginal={cuOriginal}
      onLimba={doua ? (n) => onAlege(i, n) : undefined}
    />
  );

  return (
    <main className={`flex-1 min-h-0 flex flex-col gap-2 p-2 md:p-4 w-full mx-auto ${doua ? "max-w-7xl" : "max-w-5xl"}`}>
      <div className="bg-white border border-[#e2e5f0] rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1 basis-56">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              stare?.stare === "live" && stare.gazda_activa
                ? "bg-red-500 animate-pulse"
                : stare?.stare === "pauza"
                  ? "bg-amber-400"
                  : "bg-slate-300"
            }`}
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#18257f] truncate">{titlu || t.titlu}</div>
            <div className="text-[11px] text-slate-500 truncate">{cine.nume}</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {!doua && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-600">{t.citesc}</span>
              <AlegeLimba limba={limbi[0]} onLimba={(l) => onAlege(0, l)} />
            </div>
          )}
          <Bifa checked={doua} onChange={onDoua}>
            {t.douaLimbi}
          </Bifa>
        </div>
        <div className="flex items-center gap-3">
          <Bifa checked={cuOriginal} onChange={setCuOriginal}>
            {t.original}
          </Bifa>
          <Comutator<Marime> mic value={marime} optiuni={[["m", "A"], ["l", "A+"], ["xl", "A++"]]} onChange={setMarime} />
          <Buton mic tip="fantoma" onClick={onIesi}>
            {t.iesi}
          </Buton>
        </div>
      </div>

      {problema && <Mesaj ton={definitiv ? "eroare" : "atentie"}>{t[problema]}</Mesaj>}
      {!problema && stare?.stare === "incheiata" && <Mesaj ton="ok">{t.incheiata}</Mesaj>}
      {!problema && stare?.stare === "pauza" && <Mesaj ton="atentie">{t.pauza}</Mesaj>}
      {!problema && stare?.stare === "asteptare" && <Mesaj>{t.asteptare}</Mesaj>}
      {!problema && stare?.stare === "live" && !stare.gazda_activa && <Mesaj ton="atentie">{t.gazdaTacuta}</Mesaj>}

      {doua ? (
        // pe ecran lat, alăturate; pe telefon, una sub alta, fiecare cu derularea ei
        <div className="flex-1 min-h-0 grid grid-rows-2 md:grid-rows-1 md:grid-cols-2 gap-2">
          {aratate.map((l, i) => coloana(l, i as 0 | 1))}
        </div>
      ) : (
        coloana(limbi[0], 0)
      )}
    </main>
  );
}

/** O coloană de citire: frazele unei limbi, cu ora, și fraza încă deschisă. Vorbește în limba ei. */
function Coloana({
  limba,
  date,
  transmite,
  marimeText,
  cuOriginal,
  onLimba,
}: {
  limba: Limba;
  date: DateLimba | undefined;
  /** Ședința e live și gazda transmite: o limbă încă nepornită spune că pornește. */
  transmite: boolean;
  marimeText: string;
  cuOriginal: boolean;
  /** Cu două coloane, fiecare își are deasupra comutatorul de limbă. */
  onLimba?: (l: Limba) => void;
}) {
  const t = TEXT[limba];
  const zona = useRef<HTMLDivElement | null>(null);
  const [laZi, setLaZi] = useState(true);
  const linii = date?.linii ?? FARA_LINII;
  const deschis = date?.deschis ?? null;

  // derulare: rămâne la zi cât timp cititorul nu a urcat în text
  useEffect(() => {
    const z = zona.current;
    if (z && laZi) z.scrollTop = z.scrollHeight;
  }, [linii, deschis, laZi]);

  const d = deschis ? afisare(deschis, limba) : null;
  const numeLimba = t.limbi[limba];

  return (
    <section lang={limba} className="flex-1 min-h-0 flex flex-col gap-2">
      {onLimba && (
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-slate-600">{t.citesc}</span>
          <AlegeLimba limba={limba} onLimba={onLimba} />
        </div>
      )}
      {transmite && date && !date.pornita && <Mesaj>{t.pornesc(numeLimba)}</Mesaj>}
      <div
        ref={zona}
        onScroll={(e) => {
          const z = e.currentTarget;
          setLaZi(z.scrollHeight - z.scrollTop - z.clientHeight < 80);
        }}
        className="relative flex-1 min-h-0 overflow-y-auto bg-white border border-[#e2e5f0] rounded-xl px-4 py-3"
      >
        {!linii.length && !d && <p className="text-sm text-slate-400">{t.gol(numeLimba)}</p>}
        <div className="flex flex-col gap-3">
          {linii.map((l) => {
            const a = afisare(l, limba);
            return (
              <div key={l.k} className="flex gap-3">
                <span className="text-[10.5px] text-slate-400 tabular-nums pt-1.5 shrink-0">{hms(l.ms)}</span>
                <div className="min-w-0">
                  <p className={`${marimeText} leading-snug ${a.asteapta ? "text-slate-400 italic" : "text-slate-800"}`}>
                    {a.principal}
                  </p>
                  {cuOriginal && a.original && !a.asteapta && <p className="text-xs text-slate-400 mt-0.5">{a.original}</p>}
                </div>
              </div>
            );
          })}
          {d && (
            <div className="flex gap-3">
              <span className="text-[10.5px] text-slate-300 pt-1.5 shrink-0">{t.acum}</span>
              <div className="min-w-0">
                <p className={`${marimeText} leading-snug text-slate-500`}>
                  {d.principal}
                  <span className="inline-block w-1.5 h-4 ml-1 align-middle bg-slate-300 animate-pulse" />
                </p>
                {cuOriginal && d.original && !d.asteapta && <p className="text-xs text-slate-400 mt-0.5">{d.original}</p>}
              </div>
            </div>
          )}
        </div>
      </div>
      {!laZi && (
        <div className="flex justify-center shrink-0">
          <Buton
            mic
            tip="primar"
            onClick={() => {
              setLaZi(true);
              const z = zona.current;
              if (z) z.scrollTop = z.scrollHeight;
            }}
          >
            {t.laZi}
          </Buton>
        </div>
      )}
    </section>
  );
}
