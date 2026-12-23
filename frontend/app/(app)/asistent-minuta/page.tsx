"use client";
// Asistent Minută 1.2 (alpha): pregătirea, ședința live (sau redarea unei înregistrări) și
// „După ședință”. Ședința curentă stă în adresă (?s=…), ca o reîncărcare să o poată relua.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ToolCard from "@/components/ToolCard";
import DupaSedinta from "@/components/asistent/DupaSedinta";
import Pregatire from "@/components/asistent/Pregatire";
import Sedinta from "@/components/asistent/Sedinta";
import { Etape, Mesaj } from "@/components/asistent/ui";
import { useAcces } from "@/lib/acces";
import { api } from "@/lib/asistent/api";
import { stergeVoci } from "@/lib/asistent/vociIdb";
import type { Captura, RezultatCaptare } from "@/lib/asistent/audio";
import type { Sesiune, StareServicii } from "@/lib/asistent/tipuri";

function numeDinEmail(email: string): string {
  return (email.split("@")[0] || "")
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(" ");
}

function seteazaAdresa(sid: string | null) {
  const url = new URL(window.location.href);
  if (sid) url.searchParams.set("s", sid);
  else url.searchParams.delete("s");
  window.history.replaceState(null, "", url.toString());
}

export default function AsistentMinutaPage() {
  const { acces } = useAcces();
  const [stare, setStare] = useState<StareServicii | null>(null);
  const [intrebari, setIntrebari] = useState<string[]>([]);
  const [sesiune, setSesiune] = useState<Sesiune | null>(null);
  const [captura, setCaptura] = useState<{ c: Captura; r: RezultatCaptare } | null>(null);
  const [mod, setMod] = useState<"live" | "reda">("live");
  const [jobFinal, setJobFinal] = useState<string | null>(null);
  const [eroare, setEroare] = useState("");
  const [seIncarca, setSeIncarca] = useState(false);

  const incarcaStare = useCallback(() => {
    api.stare().then(setStare).catch((e) => setEroare(e.message));
  }, []);

  const deschide = useCallback(async (sid: string) => {
    setSeIncarca(true);
    setEroare("");
    try {
      const s = await api.sesiune(sid);
      setSesiune(s);
      setMod(s.sursa === "live" ? "live" : "reda");
      seteazaAdresa(s.id);
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Ședința nu s-a putut deschide");
      seteazaAdresa(null);
    } finally {
      setSeIncarca(false);
    }
  }, []);

  useEffect(() => {
    incarcaStare();
    api.catalog().then((c) => setIntrebari(c.intrebari_rapide)).catch(() => {});
    const sid = new URLSearchParams(window.location.search).get("s");
    // după randare: deschiderea schimbă starea paginii
    const t = sid ? setTimeout(() => void deschide(sid), 0) : undefined;
    return () => clearTimeout(t);
  }, [incarcaStare, deschide]);

  // o ședință live nu se părăsește din greșeală
  useEffect(() => {
    if (sesiune?.stare !== "live") return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [sesiune?.stare]);

  const numeUtilizator = numeDinEmail(acces?.email ?? "");

  async function reda(s: Sesiune) {
    try {
      const pornita = await api.porneste(s.id, s.sursa, false);
      setMod("reda");
      setSesiune({ ...pornita, final_date: s.final_date });
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Redarea nu a pornit");
    }
  }

  async function direct(s: Sesiune) {
    try {
      const { job_id } = await api.incheie(s.id);
      void stergeVoci(s.id); // fragmentele de voce ale vorbitorilor, dacă le are browserul ăsta
      setJobFinal(job_id);
      setSesiune({ ...s, stare: "procesare" });
    } catch (e) {
      setEroare(e instanceof Error ? e.message : "Nu s-a putut trece la „După ședință”");
    }
  }

  // ciorna (ședința oprită pentru moment) rămâne la „În ședință”, până la „Finalizează ședința”
  const inSedinta = sesiune?.stare === "live" || sesiune?.stare === "ciorna";
  const etapa = !sesiune || sesiune.stare === "pregatire" || sesiune.stare === "transcrisa" ? 0 : inSedinta ? 1 : 2;
  const peLat = inSedinta;

  return (
    <div className={peLat ? "p-3" : "p-6 max-w-5xl"}>
      {!peLat && (
        <ToolCard
          icon="🎙️"
          title="Asistent Minută 1.2"
          description="Ascultă ședința (Teams, Zoom, în sală), o transcrie și o traduce live, leagă ce se spune de discuțiile anterioare și scrie minuta F.05 · (alpha)"
          tool="asistent-minuta"
        />
      )}
      {!peLat && (
        <div className="flex items-center justify-between gap-3">
          <Etape curenta={etapa} />
          <Link href="/asistent-minuta/prototip" className="text-[11px] text-slate-400 hover:text-[#18257f] mb-4">
            Prototipul 1.0 (pre-alpha) →
          </Link>
        </div>
      )}
      {eroare && (
        <div className="mb-3">
          <Mesaj ton="eroare">{eroare}</Mesaj>
        </div>
      )}
      {seIncarca && <Mesaj>Se deschide ședința…</Mesaj>}

      {!seIncarca && (!sesiune || sesiune.stare === "pregatire" || sesiune.stare === "transcrisa") && (
        <Pregatire
          stare={stare}
          sesiune={sesiune}
          onSesiune={(s) => {
            setSesiune(s);
            seteazaAdresa(s?.id ?? null);
          }}
          onDeschide={(sid) => void deschide(sid)}
          onPornesteLive={(s, c, r) => {
            setCaptura({ c, r });
            setMod("live");
            setSesiune(s);
          }}
          onReda={(s) => void reda(s)}
          onDirect={(s) => void direct(s)}
          onReincarcaStare={incarcaStare}
        />
      )}

      {!seIncarca && sesiune && inSedinta && (
        <Sedinta
          key={sesiune.id}
          sesiune={sesiune}
          captura={captura?.c ?? null}
          rezultatCaptura={captura?.r ?? null}
          mod={mod}
          segmenteRedare={mod === "reda" ? sesiune.final_date?.segmente ?? [] : undefined}
          stare={stare}
          numeUtilizator={numeUtilizator}
          intrebariRapide={intrebari}
          onIncheiat={(jobId) => {
            setJobFinal(jobId);
            setCaptura(null);
            setSesiune((s) => (s ? { ...s, stare: "procesare" } : s));
          }}
          onStare={(st) => {
            // captura din pregătire e oprită acum: o redeschidere a ciornei nu o mai folosește
            if (st === "ciorna") setCaptura(null);
            setSesiune((s) => (s ? { ...s, stare: st } : s));
          }}
          onInapoi={() => {
            setSesiune(null);
            setCaptura(null);
            seteazaAdresa(null);
          }}
        />
      )}

      {!seIncarca && sesiune && (sesiune.stare === "procesare" || sesiune.stare === "finala") && (
        <DupaSedinta
          sesiune={sesiune}
          jobId={jobFinal}
          numeUtilizator={numeUtilizator}
          onSesiune={setSesiune}
          onInapoi={() => {
            setSesiune(null);
            setJobFinal(null);
            seteazaAdresa(null);
          }}
        />
      )}
    </div>
  );
}
