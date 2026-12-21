"use client";
import { useEffect, useState } from "react";
import { getAccesEu, type AccesEu } from "@/lib/api";

/** Modulele site-ului, cu eticheta din meniu (aceleași chei ca în backend/acces.py). */
export const MODULE_ETICHETE: Record<string, string> = {
  minuta: "Minută",
  mockup: "Mockup",
  scenarii: "Scenarii",
  "scop-core": "Scop CORE",
  training: "Training",
  "asistent-minuta": "Asistent Minută",
  "traducere-live": "Traducere live",
};

/** Ruta paginii → modulul de care ține; paginile care nu sunt aici sunt comune tuturor. */
export const MODUL_RUTA: Record<string, string> = {
  "/minuta": "minuta",
  "/mockup": "mockup",
  "/scenarii": "scenarii",
  "/scop-core": "scop-core",
  "/training": "training",
  "/asistent-minuta": "asistent-minuta",
  "/asistent-minuta/prototip": "asistent-minuta",
  "/traducere-live": "traducere-live",
};

/** Folderul documentelor → modulul (contextele de proiect țin de Minută). */
export const MODUL_TOOL: Record<string, string> = {
  minuta: "minuta",
  context: "minuta",
  mockup: "mockup",
  scenarii: "scenarii",
  "scop-core": "scop-core",
  training: "training",
  "asistent-minuta": "asistent-minuta",
};

let promisiune: Promise<AccesEu> | null = null;

/** Accesul utilizatorului curent: o singură cerere pe încărcarea paginii, împărțită de toate componentele. */
export function incarcaAcces(fortat = false): Promise<AccesEu> {
  if (!promisiune || fortat) {
    promisiune = getAccesEu().catch((e) => {
      promisiune = null;
      throw e;
    });
  }
  return promisiune;
}

export function useAcces(): { acces: AccesEu | null; eroare: string } {
  const [acces, setAcces] = useState<AccesEu | null>(null);
  const [eroare, setEroare] = useState("");
  useEffect(() => {
    let viu = true;
    incarcaAcces()
      .then((a) => {
        if (viu) setAcces(a);
      })
      .catch((e) => {
        if (viu) setEroare(e instanceof Error ? e.message : "Accesul nu a putut fi verificat");
      });
    return () => {
      viu = false;
    };
  }, []);
  return { acces, eroare };
}

/** Grupul invitaților la traducerea live (aceeași cheie ca în backend/acces.py). */
export const GRUP_INVITATI = "invitati";
/** Pagina la care ajunge un invitat. */
export const PAGINA_INVITAT = "/traducere-live";
/** Paginile comune pe care le vede și un invitat; celelalte (Acasă, Repository, Invită) îl duc la traducere. */
export const PAGINI_COMUNE_INVITAT = new Set(["/account"]);

/** Invitat = cont din grupul „Invitați”: vede doar modulele grupului (traducerea live) și contul lui. */
export function eInvitat(acces: AccesEu | null): boolean {
  return !!acces && !acces.admin && acces.grup.id === GRUP_INVITATI;
}

/** True dacă pagina/modulul poate fi folosit. Fără modul = pagină comună. */
export function poateFolosi(acces: AccesEu | null, modul: string | undefined): boolean {
  return !modul || (acces?.module.includes(modul) ?? false);
}
