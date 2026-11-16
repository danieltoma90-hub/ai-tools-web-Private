# -*- coding: utf-8 -*-
"""Bucketul privat `asistent`: ședințele, fișele și înregistrările Asistentului de minută.

Nu stau în `documents`, ca să nu apară în Repository: acolo ajung doar minutele generate.
Structura:
  <proprietar>/sesiuni.json                 indexul ședințelor
  <proprietar>/parteneri.json               partenerii (numele, țara, domeniul)
  <proprietar>/p/<partener>/fisa.json       fișa din informații publice
  <proprietar>/s/<sesiune>/sesiune.json     setările, agenda, vorbitorii, cardurile, discuția
  <proprietar>/s/<sesiune>/segmente.json    transcrierea live
  <proprietar>/s/<sesiune>/final.json       transcrierea finală, după ședință
  <proprietar>/s/<sesiune>/audio/…          înregistrarea, pe bucăți și reunită
  <proprietar>/s/<sesiune>/context/…        documentele încărcate ca context
"""
from __future__ import annotations

import json
import logging
import os
from typing import Any

from auth import get_supabase
from storage import _safe_email

logger = logging.getLogger(__name__)

BUCKET = "asistent"
MAX_FISIER = 52_428_800  # 50 MB, maximul planului free Supabase
_gata = False


def _asigura() -> None:
    global _gata
    if _gata:
        return
    sb = get_supabase()
    existente = {getattr(b, "name", None) or getattr(b, "id", "") for b in sb.storage.list_buckets()}
    if BUCKET not in existente:
        sb.storage.create_bucket(BUCKET, options={"public": False, "file_size_limit": MAX_FISIER})
    _gata = True


def _b():
    _asigura()
    return get_supabase().storage.from_(BUCKET)


def proprietar(email: str) -> str:
    return _safe_email((email or "").lower())


def cale_sesiune(email: str, sid: str) -> str:
    return f"{proprietar(email)}/s/{sid}"


def cale_partener(email: str, pid: str) -> str:
    return f"{proprietar(email)}/p/{pid}"


def _e_lipsa(e: Exception) -> bool:
    text = f"{getattr(e, 'status', '')} {getattr(e, 'code', '')} {e}".lower()
    return "404" in text or "not_found" in text or "not found" in text


def citeste_bytes(cale: str) -> bytes | None:
    """Conținutul obiectului, sau None dacă nu există. Alte erori se propagă."""
    try:
        return _b().download(cale)
    except Exception as e:
        if _e_lipsa(e):
            return None
        raise


def citeste_json(cale: str) -> Any | None:
    date = citeste_bytes(cale)
    return None if date is None else json.loads(date)


def scrie_bytes(cale: str, date: bytes, content_type: str = "application/octet-stream") -> None:
    _b().upload(cale, date, {"upsert": "true", "content-type": content_type})


def scrie_json(cale: str, obiect: Any) -> None:
    scrie_bytes(cale, json.dumps(obiect, ensure_ascii=False).encode("utf-8"), "application/json")


def listeaza(dosar: str) -> list[dict]:
    """Obiectele dintr-un dosar (nerecursiv), sortate după nume."""
    try:
        return _b().list(dosar, {"limit": 1000, "offset": 0, "sortBy": {"column": "name", "order": "asc"}})
    except Exception as e:
        if _e_lipsa(e):
            return []
        raise


def sterge(cai: list[str]) -> None:
    for i in range(0, len(cai), 100):
        _b().remove(cai[i:i + 100])


def sterge_dosar(dosar: str) -> int:
    """Șterge tot ce e sub `dosar`, recursiv. Întoarce câte obiecte a șters."""
    de_sters: list[str] = []

    def strange(d: str) -> None:
        for item in listeaza(d):
            nume = item.get("name") or ""
            if not nume:
                continue
            cale = f"{d}/{nume}"
            if (item.get("metadata") or {}).get("size") is None and not item.get("id"):
                strange(cale)  # dosar
            else:
                de_sters.append(cale)

    strange(dosar)
    if de_sters:
        sterge(de_sters)
    return len(de_sters)


def url_incarcare(cale: str) -> dict:
    """URL semnat pentru încărcarea directă din browser (ocolește proxy-ul Vercel).

    Un URL semnat nu suprascrie un obiect existent, iar unele căi sunt fixe (VTT-ul, minuta de
    comparat): ce era acolo se șterge întâi, fără erori dacă lipsește."""
    try:
        _b().remove([cale])
    except Exception:
        pass
    semnat = _b().create_signed_upload_url(cale)
    return {"cale": cale, "signed_url": semnat["signed_url"], "token": semnat["token"]}


def url_descarcare(cale: str, expira_s: int = 3600) -> str:
    rezultat = _b().create_signed_url(cale, expira_s)
    url = rezultat.get("signedURL") or rezultat.get("signedUrl") or rezultat.get("signed_url") or ""
    if url.startswith("/"):
        url = f"{os.environ.get('SUPABASE_URL', '').rstrip('/')}/storage/v1{url}"
    return url
