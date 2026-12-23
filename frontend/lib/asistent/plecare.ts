// La închiderea paginii în timpul ședinței (fila, reîncărcarea), ultimul lot și ciorna pleacă într-o
// singură cerere `keepalive` (vezi api.ciornaLaPlecare). Browserul primește cel mult 64 KB pe astfel
// de cereri, deci corpul se taie aici, fără să atingă ordinea frazelor.
import type { Eveniment, Segment } from "./tipuri";

export type LotPlecare = {
  timp_ms: number;
  segmente: Segment[];
  evenimente: Eveniment[];
  soniox_s: { live: number; traducere: number; invitati?: number };
};

/** Limita `keepalive` e de 64 KB; restul e marjă. */
export const KEEPALIVE_MAX = 60_000;

const octeti = (t: string) => new TextEncoder().encode(t).length;

/** Corpul cererii, sub limită. Dacă nu încape tot, rămân frazele cele mai vechi (serverul le primește
 *  doar în ordine, fără goluri), iar evenimentele care nu încap nici singure rămân pe dinafară. */
export function corpPlecare(lot: LotPlecare): string {
  let evenimente = lot.evenimente;
  let loc = KEEPALIVE_MAX - octeti(JSON.stringify({ ...lot, segmente: [] }));
  if (loc < 0) {
    evenimente = [];
    loc = KEEPALIVE_MAX - octeti(JSON.stringify({ ...lot, segmente: [], evenimente }));
  }
  const segmente: Segment[] = [];
  for (const s of lot.segmente) {
    const m = octeti(JSON.stringify(s)) + 1; // și virgula dintre ele
    if (m > loc) break;
    loc -= m;
    segmente.push(s);
  }
  return JSON.stringify({ ...lot, segmente, evenimente });
}
