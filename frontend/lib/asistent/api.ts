// Apelurile Asistentului de minută spre backend, prin proxy-ul Vercel (cereri scurte).
import { pollJob, type JobStatus } from "@/lib/poll";
import { idFila } from "./fila";
import { corpPlecare, type LotPlecare } from "./plecare";
import { stergeBucati } from "./bucatiIdb";
import { stergeVoci } from "./vociIdb";
import type {
  Comparatie,
  DocContext,
  Eveniment,
  Final,
  Fisa,
  Invitat,
  ItemMinuta,
  Partener,
  RaspunsLive,
  RezumatSesiune,
  Segment,
  Sesiune,
  Setari,
  StareInvitati,
  StareScurta,
  StareServicii,
  SubiectAgenda,
} from "./tipuri";

const B = "/api/proxy/asistent-minuta";
/** Cererile care înregistrează sau schimbă starea ședinței poartă id-ul filei: serverul lasă o singură
 *  filă să înregistreze (vezi lib/asistent/fila.ts). */
const cuFila = (cale: string) => `${cale}${cale.includes("?") ? "&" : "?"}motor=${encodeURIComponent(idFila())}`;

/** O cerere respinsă de server, cu codul HTTP: motorul ședinței deosebește un refuz (4xx) de o cădere de
 *  rețea sau de un server căzut, pe care le reîncearcă până trec. */
export class EroareServer extends Error {
  constructor(
    mesaj: string,
    readonly status: number
  ) {
    super(mesaj);
  }
}

async function cere<T>(cale: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${B}${cale}`, init);
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined") {
      const corp = await res.text().catch(() => "");
      const motiv = corp.includes("dezactivat") ? "dezactivat" : "session_expired";
      window.location.href = `/login?error=${motiv}`;
      throw new Error("Sesiune expirată — te reautentifici.");
    }
    let detaliu = `Eroare server (${res.status})`;
    try {
      const text = await res.text();
      try {
        const d = JSON.parse(text);
        detaliu = (typeof d.detail === "string" ? d.detail : null) ?? d.message ?? text ?? detaliu;
      } catch {
        detaliu = text || detaliu;
      }
    } catch {
      // corp necitibil
    }
    throw new EroareServer(detaliu, res.status);
  }
  return (await res.json()) as T;
}

function json(metoda: string, corp: unknown): RequestInit {
  return { method: metoda, headers: { "Content-Type": "application/json" }, body: JSON.stringify(corp) };
}

export type Semnat = { cale: string; signed_url: string; token: string };

/** Urcă un fișier direct în Storage, la URL-ul semnat (fără proxy, fără limita de 4,5 MB). */
export async function urca(semnat: Semnat, corp: Blob, tip?: string): Promise<void> {
  const res = await fetch(semnat.signed_url, {
    method: "PUT",
    headers: { "Content-Type": tip || corp.type || "application/octet-stream" },
    body: corp,
  });
  if (!res.ok) throw new EroareServer(`Încărcarea în storage a eșuat (cod ${res.status}). Reîncearcă.`, res.status);
}

export async function asteaptaJob<T extends JobStatus>(
  jobId: string,
  onStep?: (pas: string) => void,
  anulat: () => boolean = () => false
): Promise<T> {
  const rezultat = await pollJob<T>(() => cere<T>(`/job/${jobId}`), {
    cancelled: anulat,
    onStep,
    intervalMs: 2500,
    maxFailures: 6,
  });
  if (!rezultat) throw new Error("Anulat");
  return rezultat;
}

type Job = { job_id: string };

export const api = {
  stare: () => cere<StareServicii>("/stare"),
  catalog: () =>
    cere<{ verticale: { cheie: string; nume: string }[]; intrebari_rapide: string[] }>("/catalog"),

  parteneri: () => cere<Partener[]>("/parteneri"),
  adaugaPartener: (nume: string, tara: string, domeniu: string) =>
    cere<Partener>("/parteneri", json("POST", { nume, tara, domeniu })),
  fisa: (pid: string) => cere<{ fisa: Fisa | null; veche: boolean }>(`/parteneri/${pid}/fisa`),
  genereazaFisa: (pid: string, model: string) => cere<Job>(`/parteneri/${pid}/fisa`, json("POST", { model })),
  calibrare: (corp: {
    partener_id: string;
    domeniu: string;
    subiect: string;
    context_titluri: string[];
    model: string;
  }) => cere<Job>("/calibrare", json("POST", corp)),

  sesiuni: () =>
    cere<{ sesiuni: RezumatSesiune[]; parteneri: Partener[]; audio_total_bytes: number }>("/sesiuni"),
  sesiuneNoua: (partener_id: string, subiect: string, din_sesiune = "") =>
    cere<Sesiune>("/sesiuni", json("POST", { partener_id, subiect, din_sesiune })),
  sesiune: (sid: string) => cere<Sesiune>(cuFila(`/sesiuni/${sid}`)),
  modifica: (
    sid: string,
    corp: { subiect?: string; setari?: Partial<Setari>; agenda?: (string | Partial<SubiectAgenda>)[]; context?: DocContext[] }
  ) => cere<Sesiune>(`/sesiuni/${sid}`, json("PATCH", corp)),
  /** Ștergerea ședinței; fragmentele ei de voce (vociIdb.ts) și bucățile de înregistrare rămase pe disc
   *  (bucatiIdb.ts) din browserul ăsta pleacă și ele. */
  sterge: async (sid: string) => {
    const r = await cere<{ sters: boolean }>(`/sesiuni/${sid}`, { method: "DELETE" });
    await Promise.all([stergeVoci(sid), stergeBucati(sid)]);
    return r;
  },

  cautaContext: (sid: string, q = "") =>
    cere<{ rezultate: (DocContext & { scor: number })[] }>(`/sesiuni/${sid}/context/cauta?q=${encodeURIComponent(q)}`),
  /** Minutele făcute cu asistentul, de bifat: întâi cele cu partenerul ședinței, de la cea mai nouă. */
  minuteContext: (sid: string) => cere<{ minute: DocContext[] }>(`/sesiuni/${sid}/context/minute`),
  semneazaContext: (sid: string, filename: string, bytes: number) =>
    cere<Semnat>(`/sesiuni/${sid}/context/semnat`, json("POST", { filename, bytes })),

  porneste: (sid: string, sursa: string, acord: boolean) =>
    cere<Sesiune>(`/sesiuni/${sid}/porneste`, json("POST", { sursa, acord })),
  /** Cheia unui flux live: fără `traducere`, fluxul gazdei; cu ea, un flux pentru invitații din limba aceea. */
  soniox: (sid: string, traducere = "") =>
    cere<{ api_key: string; expira: string; ws_url: string; model: string; config: Record<string, unknown> }>(
      cuFila(`/sesiuni/${sid}/soniox${traducere ? `?traducere=${traducere}` : ""}`),
      { method: "POST" }
    ),
  /** `fila`: doar pentru o bucată rămasă pe disc de la altă pagină, fila care a înregistrat-o. */
  semneazaAudio: (sid: string, r: number, parte: number, bytes: number, start_ms: number, fila?: string) =>
    cere<Semnat>(cuFila(`/sesiuni/${sid}/audio/semnat`), json("POST", { r, parte, bytes, start_ms, ...(fila ? { fila } : {}) })),
  audioUrls: (sid: string, r: number) => cere<{ urls: string[] }>(`/sesiuni/${sid}/audio/${r}`),
  live: (
    sid: string,
    lot: {
      segmente: Segment[];
      evenimente: Eveniment[];
      ver: number;
      timp_ms: number;
      soniox_s: { live: number; traducere: number; invitati?: number };
      /** Fila trimite sunet acum (își ține locul de înregistrator). */
      inregistrez: boolean;
    }
  ) => cere<RaspunsLive>(cuFila(`/sesiuni/${sid}/live`), json("POST", lot)),
  intrebare: (sid: string, text: string, cu_manual: boolean) =>
    cere<{ id: string }>(`/sesiuni/${sid}/intrebare`, json("POST", { text, cu_manual })),
  /** Finalizarea (din ședință, din listă sau din „După ședință”): fragmentele de voce și bucățile rămase
   *  pe disc nu mai trebuie (din ședință, finalizarea așteaptă întâi să urce tot). */
  incheie: async (sid: string) => {
    const job = await cere<Job>(cuFila(`/sesiuni/${sid}/incheie`), { method: "POST" });
    await Promise.all([stergeVoci(sid), stergeBucati(sid)]);
    return job;
  },
  /** Ședința oprită pentru moment (ciornă), după ce pagina a oprit sunetul și a trimis ultimele fraze. */
  ciorna: (sid: string, timp_ms: number) => cere<StareScurta>(cuFila(`/sesiuni/${sid}/ciorna`), json("POST", { timp_ms })),
  /** La închiderea paginii (fila, reîncărcarea): ultimul lot și ciorna, într-o singură cerere care pleacă
   *  și după ce pagina s-a închis. Răspunsul nu-l mai citește nimeni. */
  ciornaLaPlecare: (sid: string, lot: LotPlecare): void => {
    void fetch(`${B}${cuFila(`/sesiuni/${sid}/ciorna`)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: corpPlecare(lot),
      keepalive: true,
    }).catch(() => {});
  },
  /** Ciorna devine iar ședință live; pagina pornește apoi sunetul. */
  continua: (sid: string) => cere<StareScurta>(cuFila(`/sesiuni/${sid}/continua`), { method: "POST" }),
  /** „Preia înregistrarea aici”, cerut cât fila așteaptă: `predat` dacă nicio altă filă nu mai ține
   *  locul; altfel aceea oprește ședința pentru moment (`stare` devine „ciorna”), iar fila o continuă. */
  preiaInregistrarea: (sid: string) => cere<StareScurta & { predat: boolean }>(cuFila(`/sesiuni/${sid}/motor`), { method: "POST" }),
  /** Fila care înregistra predă locul filei care l-a cerut, după ce și-a oprit sunetul și și-a trimis
   *  tot; ședința rămâne în curs. */
  preda: (sid: string, timp_ms: number) => cere<StareScurta>(cuFila(`/sesiuni/${sid}/predare`), json("POST", { timp_ms })),

  /** Deschide linkul invitaților sau îl schimbă (cei intrați cu cel vechi ies). */
  deschideLink: (sid: string) => cere<StareInvitati>(`/sesiuni/${sid}/link`, { method: "POST" }),
  opresteLink: (sid: string) => cere<StareInvitati>(`/sesiuni/${sid}/link`, { method: "DELETE" }),
  scoateInvitat: (sid: string, id: string) =>
    cere<{ invitati: Invitat[] }>(`/sesiuni/${sid}/invitati/${encodeURIComponent(id)}`, { method: "DELETE" }),
  biletGazda: (sid: string) => cere<{ bilet: string }>(`/sesiuni/${sid}/invitati/bilet`, { method: "POST" }),

  semneazaInregistrare: (sid: string, filename: string, bytes: number, tip: "audio" | "vtt") =>
    cere<Semnat>(`/sesiuni/${sid}/inregistrare/semnat`, json("POST", { filename, bytes, tip })),
  proceseazaInregistrare: (sid: string, tip: "audio" | "vtt", bytes: number) =>
    cere<Job>(`/sesiuni/${sid}/inregistrare`, json("POST", { tip, bytes })),

  final: (sid: string) => cere<Final>(`/sesiuni/${sid}/final`),
  modificaFinal: (
    sid: string,
    corp: {
      vorbitori?: Record<string, { nume: string; cum?: string }>;
      corectura?: { n: number; inainte: string; dupa: string };
      pentru_minuta?: ItemMinuta[];
    }
  ) =>
    cere<Sesiune & { rata_corecturi: Record<string, { cuvinte: number; corectate: number; rata: number }> }>(
      `/sesiuni/${sid}/final`,
      json("PATCH", corp)
    ),
  semneazaVttNume: (sid: string, filename: string) =>
    cere<Semnat>(`/sesiuni/${sid}/vtt-nume/semnat`, json("POST", { filename })),
  vttNume: (sid: string) =>
    cere<{ propuneri: Record<string, { nume: string; voturi: number }> }>(`/sesiuni/${sid}/vtt-nume`, { method: "POST" }),
  minuta: (
    sid: string,
    corp: { marcaje: boolean; limba: string; structura: string; detaliu: string; agenda_capitole: boolean }
  ) => cere<Job>(`/sesiuni/${sid}/minuta`, json("POST", corp)),
  semneazaCompara: (sid: string, filename: string) =>
    cere<Semnat>(`/sesiuni/${sid}/compara/semnat`, json("POST", { filename })),
  compara: (sid: string) => cere<Job>(`/sesiuni/${sid}/compara`, { method: "POST" }),

  semneazaManual: (filename: string, bytes: number) =>
    cere<Semnat>("/manuale/semnat", json("POST", { filename, bytes })),
  incarcaManual: (filename: string) => cere<Job>("/manuale", json("POST", { filename })),
};

export type JobMinuta = JobStatus & {
  filename?: string;
  docx_b64?: string;
  preview_html?: string;
  storage_path?: string;
};
export type JobComparatie = JobStatus & { comparatie?: Comparatie };
export type JobFinal = JobStatus & { final?: Final; sesiune?: Sesiune };
