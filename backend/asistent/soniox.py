# -*- coding: utf-8 -*-
"""Soniox: transcrierea sunetului (Claude nu primește sunet).

Cheia stă doar pe server (`SONIOX_API_KEY`, Render → Environment). Browserul primește chei
temporare, valabile o oră pentru deschiderea fluxului live. Transcrierea finală, după
ședință, rulează asincron pe înregistrarea din Storage (URL semnat).

Comutatoare din mediu, fără deploy:
  SONIOX_REGIUNE         ""/"us" (implicit), "eu", "jp", "in" — proiectul Soniox trebuie
                         să fie în aceeași regiune (se cere din consola Soniox)
  SONIOX_MODEL_LIVE      implicit stt-rt-v6
  SONIOX_MODEL_ASINCRON  implicit stt-async-v6
"""
from __future__ import annotations

import asyncio
import logging
import os
from typing import Any

import httpx

logger = logging.getLogger(__name__)

GAZDE = {
    "": ("api.soniox.com", "stt-rt.soniox.com"),
    "us": ("api.soniox.com", "stt-rt.soniox.com"),
    "eu": ("api.eu.soniox.com", "stt-rt.eu.soniox.com"),
    "jp": ("api.jp.soniox.com", "stt-rt.jp.soniox.com"),
    "in": ("api.in.soniox.com", "stt-rt.in.soniox.com"),
}

# Prețurile publice (soniox.com/pricing), pe oră de sunet. Traducerea adaugă tokenii de text
# ai traducerii (~15.000 pe oră × 4 $/milion) peste transcriere.
PRET_LIVE_ORA = 0.12
PRET_TRADUCERE_ORA = 0.06
PRET_ASINCRON_ORA = 0.10

# Transportul HTTP: None în producție; testele pun aici un httpx.MockTransport.
_transport: httpx.AsyncBaseTransport | None = None


class SonioxNeconfigurat(Exception):
    """Lipsește cheia Soniox de pe server."""


class EroareSoniox(Exception):
    """Un răspuns de eroare de la Soniox, cu mesajul pe înțeles."""

    def __init__(self, status: int, tip: str, mesaj: str):
        self.status, self.tip = status, tip
        super().__init__(mesaj)


def configurat() -> bool:
    return bool(os.environ.get("SONIOX_API_KEY", "").strip())


def model_live() -> str:
    return os.environ.get("SONIOX_MODEL_LIVE", "").strip() or "stt-rt-v6"


def model_asincron() -> str:
    return os.environ.get("SONIOX_MODEL_ASINCRON", "").strip() or "stt-async-v6"


def _gazde() -> tuple[str, str]:
    return GAZDE.get(os.environ.get("SONIOX_REGIUNE", "").strip().lower(), GAZDE[""])


def ws_url() -> str:
    return f"wss://{_gazde()[1]}/transcribe-websocket"


def _cheie() -> str:
    cheie = os.environ.get("SONIOX_API_KEY", "").strip()
    if not cheie:
        raise SonioxNeconfigurat(
            "Transcrierea nu e configurată: lipsește SONIOX_API_KEY pe server "
            "(Render → Environment). Cheia se creează în console.soniox.com → API Keys."
        )
    return cheie


def mesaj_pe_inteles(status: int, corp: Any) -> tuple[str, str]:
    """(tipul erorii, mesajul pentru utilizator)."""
    tip = ""
    detaliu = ""
    if isinstance(corp, dict):
        tip = str(corp.get("error_type") or "")
        detaliu = str(corp.get("message") or corp.get("error_message") or "")
    if status == 401:
        return tip, "Cheia Soniox de pe server nu e validă (SONIOX_API_KEY). Verific-o în console.soniox.com."
    if status == 402:
        return tip, ("Creditul Soniox s-a terminat. Adaugă fonduri în console.soniox.com → Billing "
                     "(sau pornește plata automată).")
    if status == 429:
        return tip, "Soniox refuză temporar: prea multe cereri sau fluxuri deodată. Reîncearcă peste un minut."
    if status == 403:
        return tip, "Soniox refuză accesul pentru această cheie (proiect sau regiune greșită)."
    return tip, f"Soniox a răspuns cu eroare ({status}): {detaliu or 'fără detalii'}"


async def _cerere(metoda: str, cale: str, **kw) -> Any:
    url = f"https://{_gazde()[0]}/v1{cale}"
    async with httpx.AsyncClient(transport=_transport, timeout=60) as c:
        r = await c.request(metoda, url, headers={"Authorization": f"Bearer {_cheie()}"}, **kw)
    if r.status_code >= 400:
        try:
            corp = r.json()
        except ValueError:
            corp = {"message": r.text[:300]}
        tip, mesaj = mesaj_pe_inteles(r.status_code, corp)
        raise EroareSoniox(r.status_code, tip, mesaj)
    if r.status_code == 204 or not r.content:
        return None
    return r.json()


async def cheie_temporara() -> dict:
    """O cheie de o oră pentru deschiderea fluxului live din browser."""
    raspuns = await _cerere("POST", "/auth/temporary-api-key", json={
        "usage_type": "transcribe_websocket",
        "expires_in_seconds": 3600,
        # o ședință poate dura; fluxul se redeschide oricum la 300 de minute
        "max_session_duration_seconds": 18000,
    })
    return {
        "api_key": raspuns["api_key"],
        "expira": raspuns.get("expires_at", ""),
        "ws_url": ws_url(),
        "model": model_live(),
    }


def config_transcriere(
    *, limbi: list[str], termeni: list[str] | None = None, general: list[dict] | None = None,
    text: str = "", traducere: str = "",
) -> dict:
    """Câmpurile comune live/asincron: limbile, separarea vorbitorilor, contextul, traducerea."""
    cfg: dict = {
        "language_hints": list(dict.fromkeys(l for l in limbi if l)),
        "enable_language_identification": True,
        "enable_speaker_diarization": True,
    }
    context: dict = {}
    if general:
        context["general"] = general[:8]
    if termeni:
        context["terms"] = list(dict.fromkeys(t.strip() for t in termeni if t and t.strip()))[:400]
    if text:
        context["text"] = text[:6000]
    if context:
        cfg["context"] = context
    if traducere:
        cfg["translation"] = {"type": "one_way", "target_language": traducere}
    return cfg


async def porneste_transcriere(audio_url: str, config: dict, referinta: str = "") -> str:
    """Pornește transcrierea asincronă a unui fișier de la URL; întoarce id-ul."""
    corp = {"model": model_asincron(), "audio_url": audio_url, **config}
    if referinta:
        corp["client_reference_id"] = referinta[:256]
    raspuns = await _cerere("POST", "/transcriptions", json=corp)
    return raspuns["id"]


async def stare(tid: str) -> dict:
    return await _cerere("GET", f"/transcriptions/{tid}")


async def transcript(tid: str) -> list[dict]:
    raspuns = await _cerere("GET", f"/transcriptions/{tid}/transcript")
    return list(raspuns.get("tokens") or [])


async def sterge(tid: str) -> None:
    """Soniox păstrează transcrierile asincrone 30 de zile; le ștergem imediat. Fără erori."""
    try:
        await _cerere("DELETE", f"/transcriptions/{tid}")
    except Exception as e:
        logger.warning("soniox: transcrierea %s nu s-a putut șterge: %s", tid, e)


async def asteapta(tid: str, *, interval_s: float = 5.0, maxim_s: float = 3600.0, la_pas=None) -> dict:
    """Așteaptă până transcrierea e gata; întoarce obiectul final sau ridică EroareSoniox."""
    trecut = 0.0
    while True:
        s = await stare(tid)
        st = s.get("status")
        if la_pas:
            la_pas(st)
        if st == "completed":
            return s
        if st == "error":
            raise EroareSoniox(500, str(s.get("error_type") or ""),
                               f"Soniox nu a putut transcrie înregistrarea: {s.get('error_message') or 'eroare'}")
        if trecut >= maxim_s:
            raise EroareSoniox(504, "timeout", "Transcrierea finală durează neobișnuit de mult. Reîncearcă.")
        await asyncio.sleep(interval_s)
        trecut += interval_s


async def transcrie_complet(audio_url: str, config: dict, referinta: str = "", la_pas=None) -> tuple[list[dict], int]:
    """Drumul complet: pornește, așteaptă, ia tokenii, șterge. Întoarce (tokeni, durata în ms)."""
    tid = await porneste_transcriere(audio_url, config, referinta)
    try:
        s = await asteapta(tid, la_pas=la_pas)
        return await transcript(tid), int(s.get("audio_duration_ms") or 0)
    finally:
        await sterge(tid)


async def sold() -> dict | None:
    """Soldul organizației Soniox, dacă cheia are voie să-l vadă; altfel None."""
    try:
        r = await _cerere("GET", "/organization/balance")
        return {
            "disponibil_usd": float(r.get("available_balance_usd") or 0),
            "epuizat": bool(r.get("balance_exhausted")),
            "plata_automata": bool(r.get("autopay_enabled")),
        }
    except Exception:
        return None


async def verifica() -> dict:
    """Pentru pagina de stare: e configurat, merge cheia, cât credit are."""
    if not configurat():
        return {"configurat": False, "ok": False, "mesaj": "Lipsește SONIOX_API_KEY pe server."}
    try:
        await _cerere("GET", "/models")
    except EroareSoniox as e:
        return {"configurat": True, "ok": False, "mesaj": str(e)}
    except Exception as e:
        return {"configurat": True, "ok": False, "mesaj": f"Soniox nu răspunde: {e}"}
    return {"configurat": True, "ok": True, "mesaj": "Cheia Soniox funcționează.", "sold": await sold()}
