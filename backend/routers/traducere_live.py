# -*- coding: utf-8 -*-
"""Traducere live (`/api/traducere-live/...`): pagina invitaților unei ședințe.

Invitatul își vede ședințele live la care e invitat și cere un bilet (prin proxy, autentificat).
Cu biletul citește firul limbii lui direct de la backend, la ~1 s. Tot aici scrie și laptopul
gazdei frazele fiecărei limbi, cu biletul lui. Detaliile sunt în asistent/invitati.py.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import acces
from asistent import invitati as inv
from asistent import sesiune as ses

MODUL = "traducere-live"
router = APIRouter(prefix="/traducere-live")
cere = acces.cere_modul(MODUL)


def _gazda(s: dict) -> str:
    return acces.nume_utilizator({"email": s["email"]})


def _sedinta(sid: str) -> dict | None:
    """Ședința din memoria serverului (o ședință live e mereu acolo), oricare i-ar fi starea."""
    return next(iter(ses.in_memorie(sid)), None)


@router.get("/sedinte")
async def sedinte(user=Depends(cere)):
    """Ședințele live la care e invitat utilizatorul."""
    email = acces.email_din(user)
    rez = [{"sid": s["id"], "titlu": inv.titlu(s), "gazda": _gazda(s), "pornita": (s.get("acord") or {}).get("ora", "")}
           for s in ses.in_memorie() if s.get("stare") == "live" and inv.e_invitat(s, email)]
    return {"sedinte": sorted(rez, key=lambda x: x["pornita"], reverse=True)}


@router.post("/sedinte/{sid}/bilet")
async def bilet(sid: str, user=Depends(cere)):
    """Biletul de 10 minute al invitatului. Se dă oricare ar fi starea ședinței: biletul poate expira și
    după încheiere, iar firul spune atunci „s-a încheiat” (fără text), nu „nu e live”."""
    email = acces.email_din(user)
    s = _sedinta(sid)
    if s is None or not inv.e_invitat(s, email):
        raise HTTPException(status_code=404, detail="Ședința nu e live acum sau nu ești invitat la ea.")
    return {"bilet": inv.bilet(sid, email, "invitat"), "titlu": inv.titlu(s), "gazda": _gazda(s)}


def _verifica(b: str, sid: str, rol: str) -> dict:
    try:
        date = inv.verifica_bilet(b, sid)
    except inv.BiletInvalid as e:
        raise HTTPException(status_code=401, detail=str(e))
    if date.get("r") != rol:
        raise HTTPException(status_code=403, detail="Biletul nu e pentru această cerere.")
    return date


@router.get("/fir/{sid}")
async def citeste_fir(sid: str, bilet: str = "", limba: str = "", dupa: int = 0):
    """Invitatul: frazele limbii lui de la versiunea `dupa`. Fără sesiune Supabase, doar biletul."""
    date = _verifica(bilet, sid, "invitat")
    if limba not in inv.LIMBI:
        raise HTTPException(status_code=422, detail="Limba poate fi tr, en sau ro.")
    s = _sedinta(sid)
    if s is None:  # serverul a repornit, iar gazda încă n-a resincronizat ședința
        return {"stare": "asteptare", "gazda_activa": False, "pornita": False, "limba": limba,
                "linii": [], "deschis": None, "ver": max(0, dupa), "titlu": ""}
    if not inv.e_invitat(s, date["e"]):
        raise HTTPException(status_code=403, detail="Gazda te-a scos din ședință.")
    return inv.citeste(s, date["e"], limba, max(0, dupa))


class LotFir(BaseModel):
    stare: str = "live"
    limbi: dict = Field(default_factory=dict)


@router.post("/fir/{sid}")
async def scrie_fir(sid: str, lot: LotFir, bilet: str = ""):
    """Gazda: frazele fiecărei limbi a invitaților. Răspunsul spune ce limbi se cer acum."""
    date = _verifica(bilet, sid, "gazda")
    try:
        s = await ses.obtine(date["e"], sid)
    except ses.SesiuneNegasita:
        raise HTTPException(status_code=404, detail="Ședința nu există.")
    if s["stare"] != "live":
        return {**inv.raspuns_gazda(s), "cerute": [], "stare": s["stare"]}
    return {**inv.primeste(s, lot.stare, lot.limbi), "stare": s["stare"]}
