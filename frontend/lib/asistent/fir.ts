// Firul invitaților (Traducere live). Gazda trimite frazele fiecărei limbi, iar invitații le citesc,
// fiecare la ~1 s, DIRECT la backend, cu un bilet semnat. O ședință de 6 ore cu 4 invitați ar face
// altfel peste 100.000 de cereri prin proxy-ul Vercel. Dacă backend-ul nu se poate atinge direct
// (alt domeniu decât cel permis de CORS, rețeaua), cererile trec 5 minute prin proxy; biletul merge
// la fel. Biletul se cere prin proxy, unde utilizatorul e autentificat.
import type { RaspunsFirGazda, RaspunsFirInvitat } from "./tipuri";

const DIRECT = process.env.NEXT_PUBLIC_API_URL ?? "";
const PROXY_MS = 5 * 60_000;

export class EroareFir extends Error {
  constructor(
    mesaj: string,
    readonly status: number
  ) {
    super(mesaj);
  }
}

let prinProxyPana = DIRECT ? 0 : Infinity;

async function detaliu(res: Response): Promise<string> {
  try {
    const d = await res.json();
    if (typeof d?.detail === "string") return d.detail;
  } catch {
    // corp necitibil
  }
  return `Eroare server (${res.status})`;
}

async function cerereFir<T>(cale: string, init?: RequestInit): Promise<T> {
  const cu = (baza: string) => fetch(`${baza}${cale}`, { ...init, cache: "no-store" });
  let res: Response;
  if (Date.now() >= prinProxyPana) {
    try {
      res = await cu(`${DIRECT}/api`);
    } catch {
      prinProxyPana = Date.now() + PROXY_MS;
      res = await cu("/api/proxy");
    }
  } else {
    res = await cu("/api/proxy");
  }
  if (!res.ok) throw new EroareFir(await detaliu(res), res.status);
  return (await res.json()) as T;
}

export const fir = {
  citeste: (sid: string, bilet: string, limba: string, dupa: number) =>
    cerereFir<RaspunsFirInvitat>(
      `/traducere-live/fir/${sid}?bilet=${encodeURIComponent(bilet)}&limba=${limba}&dupa=${dupa}`
    ),
  trimite: (sid: string, bilet: string, corp: unknown) =>
    cerereFir<RaspunsFirGazda>(`/traducere-live/fir/${sid}?bilet=${encodeURIComponent(bilet)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corp),
    }),
};

// ── pagina invitatului: cereri scurte, prin proxy (utilizatorul autentificat) ──

async function cereProxy<T>(cale: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy/traducere-live${cale}`, { ...init, cache: "no-store" });
  if (res.status === 401 && typeof window !== "undefined") {
    const corp = await res.text().catch(() => "");
    window.location.href = `/login?error=${corp.includes("dezactivat") ? "dezactivat" : "session_expired"}`;
    throw new EroareFir("Sesiune expirată — te reautentifici.", 401);
  }
  if (!res.ok) throw new EroareFir(await detaliu(res), res.status);
  return (await res.json()) as T;
}

export type SedintaLive = { sid: string; titlu: string; gazda: string; pornita: string };

export const traducereLive = {
  sedinte: () => cereProxy<{ sedinte: SedintaLive[] }>("/sedinte"),
  bilet: (sid: string) => cereProxy<{ bilet: string; titlu: string; gazda: string }>(`/sedinte/${sid}/bilet`, { method: "POST" }),
};
