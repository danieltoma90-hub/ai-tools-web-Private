// Firul invitaților (Traducere live). Gazda trimite frazele fiecărei limbi, iar invitații le citesc
// DIRECT la backend, cu un bilet semnat; citirea așteaptă pe server până apare ceva nou. O ședință de 6
// ore cu 4 invitați ar face altfel peste 100.000 de cereri prin proxy-ul Vercel.
//
// Gazda: dacă backend-ul nu se poate atinge direct (alt domeniu decât cel permis de CORS, rețeaua),
// cererile ei trec 5 minute prin proxy, unde e autentificată; biletul merge la fel.
// Invitatul n-are cont, deci nici proxy: intră cu linkul ședinței și vorbește doar direct cu backend-ul.
// Codul linkului pleacă în corpul cererii, nu în adresă (nu ajunge în jurnalele serverului).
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

async function raspuns<T>(res: Response): Promise<T> {
  if (!res.ok) throw new EroareFir(await detaliu(res), res.status);
  return (await res.json()) as T;
}

/** Gazda: direct, iar dacă nu se poate, 5 minute prin proxy. */
async function cerereGazda<T>(cale: string, init?: RequestInit): Promise<T> {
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
  return raspuns<T>(res);
}

/** Invitatul: doar direct. O rețea căzută ajunge la pagină ca status 0. */
async function cerereInvitat<T>(cale: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${DIRECT}/api${cale}`, { ...init, cache: "no-store" });
  } catch {
    throw new EroareFir("Fără conexiune la server.", 0);
  }
  return raspuns<T>(res);
}

const post = (corp: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(corp),
});

export const fir = {
  trimite: (sid: string, bilet: string, corp: unknown) =>
    cerereGazda<RaspunsFirGazda>(`/traducere-live/fir/${sid}?bilet=${encodeURIComponent(bilet)}`, post(corp)),
};

// ── invitatul, cu linkul ședinței ───────────────────────────────────────────

export type DespreLink = { titlu: string; gazda: string; stare: string };
export type IntrareInvitat = { bilet: string; id: string; nume: string; titlu: string; expira_s: number };

export const invitat = {
  despre: (sid: string, cod: string) => cerereInvitat<DespreLink>(`/traducere-live/link/${sid}`, post({ cod })),
  intra: (sid: string, cod: string, id: string, nume: string) =>
    cerereInvitat<IntrareInvitat>(`/traducere-live/link/${sid}/bilet`, post({ cod, id, nume })),
  /** `limbi`: ce limbi arată acum pagina, în ordinea coloanelor („tr,en”), ca gazda să le traducă doar
   *  pe acestea. `v` e amprenta primită la citirea dinainte: cu ea, serverul ține cererea până la
   *  `asteapta` secunde, până apare ceva nou (vezi citireInvitat.ts); `semnal` o anulează. */
  citeste: (
    sid: string,
    bilet: string,
    limba: string,
    dupa: number,
    limbi: string[] = [limba],
    opt: { v?: string; asteapta?: number; semnal?: AbortSignal } = {}
  ) =>
    cerereInvitat<RaspunsFirInvitat>(
      `/traducere-live/fir/${sid}?bilet=${encodeURIComponent(bilet)}&limba=${limba}&dupa=${dupa}` +
        `&limbi=${encodeURIComponent(limbi.join(","))}` +
        (opt.v ? `&v=${encodeURIComponent(opt.v)}` : "") +
        (opt.asteapta ? `&asteapta=${opt.asteapta}` : ""),
      { signal: opt.semnal }
    ),
};
