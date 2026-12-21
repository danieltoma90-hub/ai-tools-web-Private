"use client";
// Traducere live: pagina invitaților unei ședințe. Fiecare își alege limba și vede frazele traduse în
// ea, la o secundă-două după gazdă. Nu vede asistentul, agenda sau minuta, iar alegerea lui nu schimbă
// ce văd ceilalți. Fără ?s= : ședințele live la care e invitat utilizatorul. Cu ?s=<id> : ședința.
import { useCallback, useEffect, useRef, useState } from "react";
import ToolCard from "@/components/ToolCard";
import { Bifa, Buton, Comutator, Mesaj } from "@/components/asistent/ui";
import { EroareFir, fir, traducereLive, type SedintaLive } from "@/lib/asistent/fir";
import { LIMBI, NUME_LIMBA, hms, type DeschisFir, type Limba, type LinieFir, type RaspunsFirInvitat } from "@/lib/asistent/tipuri";

const CITIRE_MS = 1000;
const LISTA_MS = 10_000;
const CHEIE_LIMBA = "traducere-live-limba";
const MARIMI = { m: "text-base", l: "text-lg", xl: "text-2xl" } as const;
type Marime = keyof typeof MARIMI;

function limbaImplicita(): Limba {
  const salvata = typeof window !== "undefined" ? window.localStorage.getItem(CHEIE_LIMBA) : null;
  if (salvata && (LIMBI as string[]).includes(salvata)) return salvata as Limba;
  const nav = typeof navigator !== "undefined" ? navigator.language.slice(0, 2) : "";
  return nav === "tr" ? "tr" : nav === "ro" ? "ro" : "en";
}

function seteazaAdresa(sid: string | null) {
  const url = new URL(window.location.href);
  if (sid) url.searchParams.set("s", sid);
  else url.searchParams.delete("s");
  window.history.replaceState(null, "", url.toString());
}

export default function TraducereLivePage() {
  const [sid, setSid] = useState<string | null>(null);
  const [gata, setGata] = useState(false);

  useEffect(() => {
    // după randare: adresa se citește doar în browser
    const t = setTimeout(() => {
      setSid(new URLSearchParams(window.location.search).get("s"));
      setGata(true);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  return (
    <div className="p-4 md:p-6 max-w-5xl">
      <ToolCard
        icon="🌐"
        title="Traducere live"
        description="Traducerea ședinței la care ai fost invitat, în limba aleasă de tine. Fiecare invitat își alege limba; ce alegi tu nu schimbă ce văd ceilalți."
      />
      {gata &&
        (sid ? (
          <Traducere
            sid={sid}
            onIesire={() => {
              seteazaAdresa(null);
              setSid(null);
            }}
          />
        ) : (
          <ListaSedinte
            onIntra={(s) => {
              seteazaAdresa(s);
              setSid(s);
            }}
          />
        ))}
    </div>
  );
}

function ListaSedinte({ onIntra }: { onIntra: (sid: string) => void }) {
  const [sedinte, setSedinte] = useState<SedintaLive[] | null>(null);
  const [eroare, setEroare] = useState("");

  useEffect(() => {
    let viu = true;
    const incarca = () =>
      traducereLive
        .sedinte()
        .then((r) => {
          if (!viu) return;
          setSedinte(r.sedinte);
          setEroare("");
        })
        .catch((e) => viu && setEroare(e instanceof Error ? e.message : "Lista nu s-a putut încărca"));
    void incarca();
    const t = setInterval(incarca, LISTA_MS);
    return () => {
      viu = false;
      clearInterval(t);
    };
  }, []);

  if (eroare) return <Mesaj ton="eroare">{eroare}</Mesaj>;
  if (!sedinte) return <Mesaj>Caut ședințele la care ești invitat…</Mesaj>;
  if (!sedinte.length)
    return (
      <Mesaj>
        Nicio ședință live la care să fii invitat acum. Pagina se actualizează singură: ședința apare aici când gazda o
        pornește și te invită.
      </Mesaj>
    );
  return (
    <div className="flex flex-col gap-2">
      {sedinte.map((s) => (
        <div key={s.sid} className="bg-white border border-[#e2e5f0] rounded-xl p-4 flex items-center gap-4">
          <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold text-[#18257f] truncate">{s.titlu || "Ședință"}</div>
            <div className="text-xs text-slate-500">
              Gazda: {s.gazda}
              {s.pornita && ` · pornită la ${new Date(s.pornita).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" })}`}
            </div>
          </div>
          <Buton tip="primar" onClick={() => onIntra(s.sid)}>
            Intră
          </Buton>
        </div>
      ))}
    </div>
  );
}

type Afisare = { principal: string; original: string; asteapta: boolean };

/** Ce vede invitatul dintr-o frază: traducerea în limba lui, sau fraza ca atare dacă e deja în ea. */
function afisare(x: { text: string; trad: string; limba: string }, limba: string): Afisare {
  if (x.limba === limba || (!x.trad && !x.limba)) return { principal: x.text, original: "", asteapta: false };
  return { principal: x.trad.trim() || x.text, original: x.text, asteapta: !x.trad.trim() };
}

function Traducere({ sid, onIesire }: { sid: string; onIesire: () => void }) {
  const [limba, setLimba] = useState<Limba>(limbaImplicita);
  const [linii, setLinii] = useState<LinieFir[]>([]);
  const [deschis, setDeschis] = useState<DeschisFir | null>(null);
  const [stare, setStare] = useState<Pick<RaspunsFirInvitat, "stare" | "gazda_activa" | "pornita"> | null>(null);
  const [antet, setAntet] = useState({ titlu: "", gazda: "" });
  const [mesaj, setMesaj] = useState<{ ton: "info" | "atentie" | "eroare"; text: string } | null>(null);
  const [cuOriginal, setCuOriginal] = useState(false);
  const [marime, setMarime] = useState<Marime>("l");
  const [laZi, setLaZi] = useState(true);
  const zona = useRef<HTMLDivElement | null>(null);
  const r = useRef({ bilet: "", ver: 0, linii: new Map<number, LinieFir>(), limba, gen: 0 });

  const cereBilet = useCallback(async (): Promise<boolean> => {
    try {
      const b = await traducereLive.bilet(sid);
      r.current.bilet = b.bilet;
      setAntet({ titlu: b.titlu, gazda: b.gazda });
      setMesaj(null);
      return true;
    } catch (e) {
      const status = e instanceof EroareFir ? e.status : 0;
      setMesaj({
        ton: status === 404 ? "info" : "atentie",
        text:
          status === 404
            ? "Ședința nu e live acum sau nu ești invitat la ea. Încerc din nou la câteva secunde."
            : e instanceof Error
              ? e.message
              : "Nu mă pot conecta. Încerc din nou.",
      });
      return false;
    }
  }, [sid]);

  // citirea firului: o cerere pe secundă; o limbă nouă începe de la zero (de acum încolo)
  useEffect(() => {
    const x = r.current;
    const gen = ++x.gen;
    x.limba = limba;
    x.ver = 0;
    x.linii = new Map();
    let t: ReturnType<typeof setTimeout> | null = null;
    const urmatoarea = (ms: number) => {
      if (x.gen === gen) t = setTimeout(() => void citeste(), ms);
    };
    const citeste = async () => {
      if (x.gen !== gen) return;
      if (!x.bilet && !(await cereBilet())) return urmatoarea(10_000);
      try {
        const rasp = await fir.citeste(sid, x.bilet, limba, x.ver);
        if (x.gen !== gen) return;
        for (const l of rasp.linii) x.linii.set(l.k, l);
        x.ver = Math.max(x.ver, rasp.ver);
        setLinii([...x.linii.values()].sort((a, b) => a.k - b.k));
        setDeschis(rasp.deschis);
        setStare({ stare: rasp.stare, gazda_activa: rasp.gazda_activa, pornita: rasp.pornita });
        if (rasp.titlu) setAntet((a) => ({ ...a, titlu: rasp.titlu }));
        setMesaj(null);
        if (rasp.stare === "incheiata") return; // gata: textul rămâne pe ecran, cererile se opresc
        urmatoarea(CITIRE_MS);
      } catch (e) {
        const status = e instanceof EroareFir ? e.status : 0;
        if (status === 401) {
          x.bilet = ""; // serverul a repornit sau biletul a expirat: altul, imediat
          return urmatoarea(500);
        }
        if (status === 403) {
          setMesaj({ ton: "eroare", text: e instanceof Error ? e.message : "Nu mai ai acces la ședință." });
          return;
        }
        setMesaj({ ton: "atentie", text: "Conexiunea s-a întrerupt. Reîncerc…" });
        urmatoarea(3000);
      }
    };
    void citeste();
    return () => {
      x.gen += 1;
      if (t) clearTimeout(t);
    };
  }, [sid, limba, cereBilet]);

  // derulare: rămâne la zi cât timp cititorul nu a urcat în text
  useEffect(() => {
    const z = zona.current;
    if (z && laZi) z.scrollTop = z.scrollHeight;
  }, [linii, deschis, laZi]);

  const alegeLimba = (l: Limba) => {
    window.localStorage.setItem(CHEIE_LIMBA, l);
    setLinii([]);
    setDeschis(null);
    setStare(null);
    setLaZi(true);
    setLimba(l);
  };

  const d = deschis ? afisare(deschis, limba) : null;
  const marimeText = MARIMI[marime];

  return (
    <div className="flex flex-col gap-2 h-[calc(100vh-220px)] min-h-[420px]">
      <div className="bg-white border border-[#e2e5f0] rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              stare?.stare === "live" && stare.gazda_activa ? "bg-red-500 animate-pulse" : stare?.stare === "pauza" ? "bg-amber-400" : "bg-slate-300"
            }`}
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#18257f] truncate">{antet.titlu || "Ședință"}</div>
            {antet.gazda && <div className="text-[11px] text-slate-500">Gazda: {antet.gazda}</div>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-600">Citesc în</span>
          <Comutator<Limba> value={limba} optiuni={LIMBI.map((l) => [l, NUME_LIMBA[l]])} onChange={alegeLimba} />
        </div>
        <div className="ml-auto flex items-center gap-3">
          <Bifa checked={cuOriginal} onChange={setCuOriginal}>
            și originalul
          </Bifa>
          <Comutator<Marime> mic value={marime} optiuni={[["m", "A"], ["l", "A+"], ["xl", "A++"]]} onChange={setMarime} />
          <Buton mic tip="fantoma" onClick={onIesire}>
            ← Ședințele mele
          </Buton>
        </div>
      </div>

      {mesaj && <Mesaj ton={mesaj.ton}>{mesaj.text}</Mesaj>}
      {stare?.stare === "incheiata" && <Mesaj>Ședința s-a încheiat. Mulțumim!</Mesaj>}
      {stare?.stare === "pauza" && <Mesaj ton="atentie">Gazda a pus ședința pe pauză.</Mesaj>}
      {stare?.stare === "asteptare" && <Mesaj>Aștept gazda: ședința nu transmite acum.</Mesaj>}
      {stare?.stare === "live" && !stare.gazda_activa && (
        <Mesaj ton="atentie">Gazda nu mai transmite de câteva secunde (conexiunea ei). Textul continuă când revine.</Mesaj>
      )}
      {stare?.stare === "live" && stare.gazda_activa && !stare.pornita && (
        <Mesaj>Pornesc traducerea în {NUME_LIMBA[limba]}… durează câteva secunde.</Mesaj>
      )}

      <div
        ref={zona}
        onScroll={(e) => {
          const z = e.currentTarget;
          setLaZi(z.scrollHeight - z.scrollTop - z.clientHeight < 80);
        }}
        className="relative flex-1 overflow-y-auto bg-white border border-[#e2e5f0] rounded-xl px-4 py-3"
      >
        {!linii.length && !d && (
          <p className="text-sm text-slate-400">
            Textul apare aici, în {NUME_LIMBA[limba]}, de când ai intrat. Frazele spuse deja în {NUME_LIMBA[limba]} apar așa cum
            au fost spuse.
          </p>
        )}
        <div className="flex flex-col gap-3">
          {linii.map((l) => {
            const a = afisare(l, limba);
            return (
              <div key={l.k} className="flex gap-3">
                <span className="text-[10.5px] text-slate-400 tabular-nums pt-1.5 shrink-0">{hms(l.ms)}</span>
                <div className="min-w-0">
                  <p className={`${marimeText} leading-snug ${a.asteapta ? "text-slate-400 italic" : "text-slate-800"}`}>{a.principal}</p>
                  {cuOriginal && a.original && !a.asteapta && <p className="text-xs text-slate-400 mt-0.5">{a.original}</p>}
                </div>
              </div>
            );
          })}
          {d && (
            <div className="flex gap-3">
              <span className="text-[10.5px] text-slate-300 pt-1.5 shrink-0">acum</span>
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
        <div className="flex justify-center">
          <Buton
            mic
            tip="primar"
            onClick={() => {
              setLaZi(true);
              const z = zona.current;
              if (z) z.scrollTop = z.scrollHeight;
            }}
          >
            ↓ La zi
          </Buton>
        </div>
      )}
    </div>
  );
}
