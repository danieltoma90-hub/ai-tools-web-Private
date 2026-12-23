# -*- coding: utf-8 -*-
"""Traducere live (`/api/traducere-live/...`): drumurile invitaților unei ședințe, fără cont.

Invitatul are doar linkul ședinței. Cu el vede despre ce ședință e vorba și cere un bilet; cu biletul
citește firul limbii lui direct de la backend, la ~1 s. Tot aici scrie și laptopul gazdei frazele
fiecărei limbi, cu biletul lui. Codul linkului vine în corpul cererii, nu în adresă, ca să nu ajungă în
jurnalele serverului. Detaliile sunt în asistent/invitati.py.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

import acces
from asistent import invitati as inv
from asistent import sesiune as ses

router = APIRouter(prefix="/traducere-live")
NEPORNITA = "Ședința nu e pornită acum. Încearcă din nou peste câteva secunde."


def _gazda(s: dict) -> str:
    return acces.nume_utilizator({"email": s["email"]})


def _sedinta(sid: str) -> dict | None:
    """Ședința din memoria serverului (o ședință live e mereu acolo), oricare i-ar fi starea. Un
    invitat nu aduce nimic din Storage: după o repornire, ședința revine cu pagina gazdei."""
    return next(iter(ses.in_memorie(sid)), None)


class CodLink(BaseModel):
    cod: str = Field("", max_length=200)


class Intrare(CodLink):
    id: str = Field("", max_length=200)
    nume: str = Field("", max_length=1000)


@router.post("/link/{sid}")
async def despre_link(sid: str, req: CodLink):
    """Ce ședință deschide linkul, înainte ca invitatul să intre."""
    s = _sedinta(sid)
    if s is None:
        raise HTTPException(status_code=404, detail=NEPORNITA)
    try:
        inv.verifica_link(s, req.cod)
    except inv.EroareInvitat as e:
        raise HTTPException(status_code=e.cod, detail=str(e))
    return {"titlu": inv.titlu(s), "gazda": _gazda(s), "stare": "live"}


@router.post("/link/{sid}/bilet")
async def intra(sid: str, req: Intrare):
    """Biletul de 10 minute al invitatului, cu linkul ședinței. Tot aici îl reînnoiește, cu id-ul primit."""
    s = _sedinta(sid)
    if s is None:
        raise HTTPException(status_code=404, detail=NEPORNITA)
    try:
        return inv.intra(s, req.cod, req.id, req.nume)
    except inv.EroareInvitat as e:
        raise HTTPException(status_code=e.cod, detail=str(e))


def _verifica(b: str, sid: str, rol: str) -> dict:
    try:
        date = inv.verifica_bilet(b, sid)
    except inv.BiletInvalid as e:
        raise HTTPException(status_code=401, detail=str(e))
    if date.get("r") != rol:
        raise HTTPException(status_code=403, detail="Biletul nu e pentru această cerere.")
    return date


@router.get("/fir/{sid}")
async def citeste_fir(sid: str, bilet: str = "", limba: str = "", dupa: int = 0, limbi: str = ""):
    """Invitatul: frazele limbii lui de la versiunea `dupa`. Fără cont, doar biletul. Pagina cu două
    coloane trimite și `limbi` („tr,en”): ce limbi arată acum, ca gazda să nu le traducă degeaba."""
    date = _verifica(bilet, sid, "invitat")
    if limba not in inv.LIMBI:
        raise HTTPException(status_code=422, detail="Limba poate fi tr, en sau ro.")
    s = _sedinta(sid)
    if s is None:  # serverul a repornit, iar gazda încă n-a resincronizat ședința
        return inv.gol(None, limba, "asteptare", max(0, dupa))
    if inv.incheiata(s):
        return inv.gol(s, limba, "incheiata")
    try:
        inv.verifica_intrarea(s, date)
    except inv.EroareInvitat as e:
        raise HTTPException(status_code=e.cod, detail=str(e))
    return inv.citeste(s, date["i"], limba, max(0, dupa), limbi)


class LotFir(BaseModel):
    stare: str = "live"
    limbi: dict = Field(default_factory=dict)


@router.post("/fir/{sid}")
async def scrie_fir(sid: str, lot: LotFir, bilet: str = ""):
    """Gazda: frazele fiecărei limbi a invitaților. Răspunsul spune ce limbi se cer acum."""
    date = _verifica(bilet, sid, "gazda")
    try:
        s = await ses.obtine(date["i"], sid)
    except ses.SesiuneNegasita:
        raise HTTPException(status_code=404, detail="Ședința nu există.")
    if s["stare"] != "live":
        return {**inv.raspuns_gazda(s), "cerute": [], "stare": s["stare"]}
    return {**inv.primeste(s, lot.stare, lot.limbi), "stare": s["stare"]}
