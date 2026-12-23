# -*- coding: utf-8 -*-
"""„Context din baza de date”: ce documente și ședințe anterioare pot intra în contextul ședinței.

Prima variantă (spec §7): Repository-ul se caută după numele partenerului și cuvintele din subiect,
în numele fișierelor. Ședințele acestui modul cu același partener se caută și în conținut (1.2):
transcrierea și lista „Pentru minută”. Contextul nu intră automat: utilizatorul bifează.

Minutele făcute cu asistentul se pot bifa și direct, din lista tuturor ședințelor contului
(`minute`). O ședință intră prin minuta ei generată, iar fără minută prin notițe și transcriere.
Locul din context se împarte drept între documente, ca niciunul bifat să nu rămână pe dinafară.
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
_ID_SESIUNE = re.compile(r"[0-9A-Za-z_-]+")


def _norm(text: str) -> str:
    return tr.fara_diacritice(text)


def _termeni(text: str, min_len: int, excluse: set[str]) -> list[str]:
    return list(dict.fromkeys(w for w in re.findall(r"[a-z0-9]+", _norm(text)) if len(w) >= min_len and w not in excluse))


def doc_sesiune(x: dict, partener_id: str) -> dict:
    """O ședință din index (rezumatul ei) ca document de context. Numele poartă partenerul doar
    când e altul decât al ședinței pentru care se pregătește contextul."""
    p = x.get("partener") or {}
    acelasi = p.get("id") == partener_id
    nume = [x.get("creat", "")[:10], "" if acelasi else p.get("nume", ""), x.get("subiect") or "fără subiect"]
    return {"id": f"ses:{x['id']}", "tip": TIP_TOOL["asistent-minuta"] if x.get("minute") else "ședință",
            "sursa": "sesiune", "cale": x["id"], "nume": " · ".join(b for b in nume if b),
            "data": x.get("creat", ""), "partener": p.get("nume", ""), "acelasi_partener": acelasi,
            "stare": x.get("stare", ""), "minute": int(x.get("minute") or 0)}


def minute(email: str, partener: dict, sid_curent: str = "") -> list[dict]:
    """Ședințele anterioare ale contului, de bifat pentru context: întâi cele cu partenerul ședinței,
    apoi celelalte, fiecare grup de la cea mai nouă. Cele încă în pregătire n-au ce aduce."""
    lista = sorted((doc_sesiune(x, partener.get("id", "")) for x in ses.index(email)
                    if x.get("id") != sid_curent and x.get("stare") != "pregatire"),
                   key=lambda d: d["data"], reverse=True)
    return [d for d in lista if d["acelasi_partener"]] + [d for d in lista if not d["acelasi_partener"]]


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
        rezultate.append({**doc_sesiune(x, partener.get("id", "")), "motiv": motiv, "scor": 100 + len(loviri)})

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


def _text_minuta(minute: list[dict]) -> str:
    """Textul ultimei minute generate care mai e în Repository ("" dacă nu mai e niciuna)."""
    for m in reversed(minute):
        try:
            cale = storage.download_document(m["storage_path"])
        except Exception as e:
            logger.info("asistent: minuta %s nu se poate citi din Repository: %s", m.get("filename"), e)
            continue
        try:
            text = extrage(cale)
        except Exception as e:
            logger.warning("asistent: minuta %s nu s-a putut citi: %s", m.get("filename"), e)
            text = ""
        finally:
            cale.unlink(missing_ok=True)
        if text.strip():
            return text
    return ""


def _text_sesiune(email: str, sid: str) -> str:
    """O ședință anterioară ca context: minuta ei generată (ultima), iar fără minută lista
    „Pentru minută” și transcrierea (finală, dacă există)."""
    baza = depozit.cale_sesiune(email, sid)
    s = depozit.citeste_json(f"{baza}/sesiune.json") or {}
    if not s:
        return ""
    p = (s.get("partener") or {}).get("nume", "")
    antet = f"Ședința din {s.get('creat', '')[:10]}{' cu ' + p if p else ''} · subiectul: {s.get('subiect') or '—'}"
    minuta = _text_minuta(s.get("minute") or [])
    if minuta:
        return f"{antet}\nMinuta ședinței:\n{minuta}"
    final = depozit.citeste_json(f"{baza}/final.json") or {}
    seg = final.get("segmente") or depozit.citeste_json(f"{baza}/segmente.json") or []
    nume = {c: v.get("nume", "") for c, v in (s.get("vorbitori") or {}).items() if v.get("nume")}
    parti = [antet]
    if s.get("pentru_minuta"):
        parti.append("Notat pentru minută: " + "; ".join(f"[{i['tip']}] {i['text']}" for i in s["pentru_minuta"]))
    parti.append(tr.text_transcriere(seg, nume))
    return "\n".join(parti)


def _al_contului(email: str, d: dict) -> bool:
    """Intră doar ce ține de cont: ședințele lui, fișierele încărcate în dosarul lui de ședințe și
    documentele din Repository la care are acces. Lista vine din browser, deci se verifică aici."""
    cale = str(d.get("cale") or "")
    bucati = cale.split("/")
    if not cale or "\\" in cale or any(b in ("", ".", "..") for b in bucati):
        return False
    if d.get("sursa") == "sesiune":
        return bool(_ID_SESIUNE.fullmatch(cale))
    if d.get("sursa") == "incarcat":
        return bucati[:2] == [depozit.proprietar(email), "s"] and "context" in bucati[3:-1]
    if d.get("sursa") == "repository":
        return acces.acces_la_tool(email, bucati[0])
    return False


def _text_document(email: str, d: dict) -> str:
    """Textul unui document bifat ("" dacă nu ține de cont sau nu se poate citi)."""
    if not _al_contului(email, d):
        logger.warning("asistent: documentul de context %r nu ține de cont; nu intră", d.get("nume"))
        return ""
    try:
        if d["sursa"] == "sesiune":
            return _text_sesiune(email, d["cale"])
        if d["sursa"] == "repository":
            cale = storage.download_document(d["cale"])
        else:
            date = depozit.citeste_bytes(d["cale"])
            if not date:
                return ""
            with tempfile.NamedTemporaryFile(suffix=Path(d["cale"]).suffix, delete=False) as f:
                f.write(date)
                cale = Path(f.name)
        try:
            return extrage(cale)
        finally:
            cale.unlink(missing_ok=True)
    except Exception as e:
        logger.warning("asistent: documentul %s nu s-a putut citi: %s", d.get("nume"), e)
        return ""


def cote(lungimi: list[int], total: int) -> list[int]:
    """Locul din context împărțit drept: documentele scurte intră întregi, iar ce rămâne se
    împarte în părți egale între cele lungi."""
    rez = [0] * len(lungimi)
    ramas = total
    ordine = sorted(range(len(lungimi)), key=lambda i: lungimi[i])
    for k, i in enumerate(ordine):
        rez[i] = min(lungimi[i], ramas // (len(ordine) - k))
        ramas -= rez[i]
    return rez


def scurteaza(text: str, n: int) -> str:
    """Cel mult `n` caractere din text: începutul (două treimi) și sfârșitul (o treime), unde stau
    de obicei deciziile, acțiunile și punctele deschise, cu semnul tăieturii între ele."""
    if len(text) <= n:
        return text
    inceput = n * 2 // 3
    return (text[:inceput].rstrip() + f"\n[… {len(text) - n} caractere scoase …]\n"
            + text[len(text) - (n - inceput):].lstrip())


def text_documente(email: str, documente: list[dict]) -> str:
    """Textul documentelor bifate, fiecare sub numele lui. Locul (MAX_TOTAL) se împarte drept, ca
    fiecare document bifat să intre; cele lungi se scurtează, cu începutul și sfârșitul păstrate."""
    citite = [(d, t) for d in documente if (t := _text_document(email, d).strip())]
    parti = []
    for (d, text), cota in zip(citite, cote([min(len(t), MAX_PE_DOCUMENT) for _, t in citite], MAX_TOTAL)):
        scurt = scurteaza(text, cota)
        semn = " (scurtat)" if scurt != text else ""
        parti.append(f"--- {d.get('tip', 'document')}: {d.get('nume', '')}{semn} ---\n{scurt}")
    return "\n\n".join(parti)
