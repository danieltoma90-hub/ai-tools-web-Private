# -*- coding: utf-8 -*-
"""„Context din baza de date”: ce documente și ședințe anterioare pot intra în contextul ședinței.

Prima variantă (spec §7): Repository-ul se caută după numele partenerului și cuvintele din subiect,
în numele fișierelor. Ședințele acestui modul cu același partener se caută și în conținut (1.2):
transcrierea și lista „Pentru minută”. Contextul nu intră automat: utilizatorul bifează.
"""
from __future__ import annotations

import logging
import re
import tempfile
import unicodedata
from pathlib import Path

import acces
import storage
from asistent import depozit
from asistent import sesiune as ses
from asistent import transcriere as tr

logger = logging.getLogger(__name__)

MAX_PE_DOCUMENT = 30_000
MAX_TOTAL = 90_000
EXTENSII = {".docx", ".pdf", ".xlsx", ".txt", ".md", ".vtt", ".csv"}
_GENERICE = {"srl", "sa", "as", "ltd", "gmbh", "sti", "san", "tic", "ve", "and", "the", "grup", "group",
             "company", "anonim", "sirketi", "limited", "romania", "turkey"}
_STOP = {"pentru", "despre", "sedinta", "sedintei", "analiza", "discutie", "fluxul", "fluxuri", "modul",
         "charisma", "cu", "si", "de", "la", "in", "the", "and", "with", "meeting"}
TIP_TOOL = {"minuta": "minută", "context": "context de proiect", "scop-core": "document de scop",
            "asistent-minuta": "minută (asistent)", "training": "training", "scenarii": "scenarii", "mockup": "mockup"}


def _norm(text: str) -> str:
    return tr.fara_diacritice(text)


def _termeni(text: str, min_len: int, excluse: set[str]) -> list[str]:
    return list(dict.fromkeys(w for w in re.findall(r"[a-z0-9]+", _norm(text)) if len(w) >= min_len and w not in excluse))


def cauta(email: str, partener: dict, subiect: str, sid_curent: str = "") -> list[dict]:
    """Candidații pentru context, cu motivul pentru care au fost găsiți."""
    t_partener = _termeni(partener.get("nume", ""), 3, _GENERICE)
    t_subiect = _termeni(subiect, 4, _STOP)
    rezultate: list[dict] = []

    # ședințele anterioare ale modulului (ale utilizatorului)
    for x in ses.index(email):
        if x.get("id") == sid_curent:
            continue
        acelasi = (x.get("partener") or {}).get("id") == partener.get("id")
        if not acelasi:
            continue
        motiv = "ședință anterioară cu același partener"
        loviri = _loviri_in_continut(email, x["id"], t_subiect)
        if loviri:
            motiv += " · vorbește despre: " + ", ".join(loviri[:5])
        rezultate.append({"id": f"ses:{x['id']}", "tip": "ședință", "sursa": "sesiune", "cale": x["id"],
                          "nume": f"{x.get('creat', '')[:10]} · {x.get('subiect') or 'fără subiect'}",
                          "data": x.get("creat", ""), "motiv": motiv, "scor": 100 + len(loviri)})

    # Repository: documentele la care utilizatorul are deja acces
    try:
        fisiere = storage.list_files()
    except Exception as e:
        logger.warning("asistent: Repository indisponibil: %s", e)
        fisiere = []
    for f in fisiere:
        tool = f.get("tool", "")
        if not acces.acces_la_tool(email, tool):
            continue
        nume = f.get("name", "")
        if Path(nume).suffix.lower() not in EXTENSII:
            continue
        nn = _norm(nume)
        lp = [t for t in t_partener if t in nn]
        ls = [t for t in t_subiect if t in nn]
        if not lp and len(ls) < 2:
            continue
        motive = []
        if lp:
            motive.append("numele partenerului în numele fișierului")
        if ls:
            motive.append("cuvinte din subiect: " + ", ".join(ls[:4]))
        rezultate.append({"id": f"doc:{f.get('storage_path')}", "tip": TIP_TOOL.get(tool, tool), "sursa": "repository",
                          "cale": f.get("storage_path", ""), "nume": nume, "data": f.get("created_at", ""),
                          "motiv": " · ".join(motive), "scor": 10 * len(lp) + len(ls)})

    rezultate.sort(key=lambda r: (-r["scor"], r.get("data", "")), reverse=False)
    return rezultate[:40]


def _loviri_in_continut(email: str, sid: str, termeni: list[str]) -> list[str]:
    if not termeni:
        return []
    baza = depozit.cale_sesiune(email, sid)
    try:
        final = depozit.citeste_json(f"{baza}/final.json")
        seg = (final or {}).get("segmente") or depozit.citeste_json(f"{baza}/segmente.json") or []
    except Exception:
        return []
    text = _norm(" ".join(x.get("text", "") for x in seg))
    return [t for t in termeni if t in text]


# ── textul documentelor ─────────────────────────────────────────────────────

def extrage(cale: Path) -> str:
    ext = cale.suffix.lower()
    if ext == ".docx":
        from docx import Document
        doc = Document(str(cale))
        linii = [p.text for p in doc.paragraphs if p.text.strip()]
        for t in doc.tables:
            for r in t.rows:
                celule = []
                for c in r.cells:
                    x = " ".join(c.text.split())
                    if x and (not celule or celule[-1] != x):
                        celule.append(x)
                if celule:
                    linii.append(" | ".join(celule))
        return "\n".join(linii)
    if ext == ".pdf":
        from pypdf import PdfReader
        return "\n".join((p.extract_text() or "") for p in PdfReader(str(cale)).pages)
    if ext == ".xlsx":
        from openpyxl import load_workbook
        wb = load_workbook(str(cale), read_only=True, data_only=True)
        linii = []
        for ws in wb.worksheets:
            linii.append(f"## {ws.title}")
            for rand in ws.iter_rows(values_only=True):
                valori = [str(v) for v in rand if v not in (None, "")]
                if valori:
                    linii.append(" | ".join(valori))
        return "\n".join(linii)
    return cale.read_bytes().decode("utf-8", errors="ignore")


def _text_sesiune(email: str, sid: str) -> str:
    """O ședință anterioară ca context: lista „Pentru minută” și transcrierea (finală, dacă există)."""
    baza = depozit.cale_sesiune(email, sid)
    s = depozit.citeste_json(f"{baza}/sesiune.json") or {}
    final = depozit.citeste_json(f"{baza}/final.json") or {}
    seg = final.get("segmente") or depozit.citeste_json(f"{baza}/segmente.json") or []
    nume = {c: v.get("nume", "") for c, v in (s.get("vorbitori") or {}).items() if v.get("nume")}
    parti = []
    if s.get("pentru_minuta"):
        parti.append("Notat pentru minută: " + "; ".join(f"[{i['tip']}] {i['text']}" for i in s["pentru_minuta"]))
    parti.append(tr.text_transcriere(seg, nume))
    return "\n".join(parti)


def text_documente(email: str, documente: list[dict]) -> str:
    """Textul documentelor bifate, fiecare sub numele lui, cu limitele de mărime."""
    parti, total = [], 0
    for d in documente:
        try:
            if d.get("sursa") == "sesiune":
                text = _text_sesiune(email, d["cale"])
            elif d.get("sursa") == "repository":
                cale = storage.download_document(d["cale"])
                try:
                    text = extrage(cale)
                finally:
                    cale.unlink(missing_ok=True)
            elif d.get("sursa") == "incarcat":
                date = depozit.citeste_bytes(d["cale"])
                if not date:
                    continue
                with tempfile.NamedTemporaryFile(suffix=Path(d["cale"]).suffix, delete=False) as f:
                    f.write(date)
                    cale = Path(f.name)
                try:
                    text = extrage(cale)
                finally:
                    cale.unlink(missing_ok=True)
            else:
                continue
        except Exception as e:
            logger.warning("asistent: documentul %s nu s-a putut citi: %s", d.get("nume"), e)
            continue
        text = " ".join(text.split(" "))[:MAX_PE_DOCUMENT].strip()
        if not text:
            continue
        if total + len(text) > MAX_TOTAL:
            text = text[: max(0, MAX_TOTAL - total)]
        parti.append(f"--- {d.get('tip', 'document')}: {d.get('nume', '')} ---\n{text}")
        total += len(text)
        if total >= MAX_TOTAL:
            break
    return "\n\n".join(parti)
