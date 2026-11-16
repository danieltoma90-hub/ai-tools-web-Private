# -*- coding: utf-8 -*-
"""Manualele Charisma ERP CORE, ca text, pentru corelările și răspunsurile asistentului.

Manualele sunt confidențiale și nu stau în codul site-ului: administratorul le încarcă o
singură dată din pagină (.docx), serverul le extrage textul și îl păstrează în bucketul privat
`asistent`, la `_manuale/<modul>.txt`. Textul se citește apoi din memorie.
"""
from __future__ import annotations

import re
import threading
import unicodedata
from pathlib import Path

from asistent import depozit

DOSAR = "_manuale"

MODULE: dict[str, str] = {
    "introducere": "Introducere",
    "general": "Modul General",
    "achizitii": "Achiziții",
    "vanzari": "Vânzări",
    "depozit": "Depozit și stocuri",
    "mijloace-fixe": "Mijloace fixe",
    "financiar": "Financiar",
    "contabilitate": "Contabilitate",
}

# fragmente din numele fișierelor oficiale („…RO_3_ModAchizitii.docx”) → modul
_DIN_NUME = [
    ("introducere", "introducere"), ("modgeneral", "general"), ("achizitii", "achizitii"),
    ("vanzari", "vanzari"), ("depozit", "depozit"), ("mijloacefixe", "mijloace-fixe"),
    ("financiar", "financiar"), ("contabilitate", "contabilitate"),
]

# cuvinte din agendă care trimit la un modul (fără diacritice, rădăcini)
_CUVINTE = {
    "general": ["nomenclator", "parteneri", "articol", "drepturi", "utilizator", "configurar", "aprobar"],
    "achizitii": ["achizit", "aprovizion", "furnizor", "comanda furnizor", "receptie", "necesar", "procurement", "purchase"],
    "vanzari": ["vanzar", "client", "oferta", "comanda client", "factur", "pret", "discount", "sales", "livrar"],
    "depozit": ["depozit", "stoc", "gestiun", "transfer", "inventar", "lot", "valabilitate", "warehouse", "stock"],
    "mijloace-fixe": ["mijloac", "amortiz", "imobiliz", "fixed asset", "capex"],
    "financiar": ["trezorer", "plat", "incasar", "banca", "casa", "cash", "multicash", "scadent", "treasury"],
    "contabilitate": ["contab", "nota contabil", "balanta", "jurnal", "tva", "inchider", "accounting", "fiscal"],
}

_lock = threading.Lock()
_texte: dict[str, str] = {}
_disponibile: list[str] | None = None


def _fara_diacritice(text: str) -> str:
    from asistent.transcriere import fara_diacritice
    return fara_diacritice(text)


def cheie_din_nume(nume_fisier: str) -> str | None:
    n = re.sub(r"[^a-z]", "", _fara_diacritice(Path(nume_fisier).stem))
    for fragment, cheie in _DIN_NUME:
        if fragment in n:
            return cheie
    return None


def extrage_text_docx(cale: Path) -> str:
    """Textul manualului, cu titlurile marcate „#” și tabelele pe rânduri „a | b | c”."""
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = Document(str(cale))
    linii: list[str] = []
    for el in doc.element.body.iterchildren():
        tag = el.tag.split("}")[-1]
        if tag == "p":
            p = Paragraph(el, doc)
            t = " ".join(p.text.split())
            if not t:
                continue
            stil = (p.style.name if p.style is not None else "") or ""
            if stil.startswith(("Heading", "Titlu")):
                nivel = int("".join(ch for ch in stil if ch.isdigit()) or 1)
                linii.append("#" * min(nivel + 1, 4) + " " + t)
            else:
                linii.append(t)
        elif tag == "tbl":
            for rand in Table(el, doc).rows:
                celule: list[str] = []
                for c in rand.cells:
                    x = " ".join(c.text.split())
                    if x and (not celule or celule[-1] != x):
                        celule.append(x)
                if celule:
                    linii.append(" | ".join(celule))
    return "\n".join(linii)


def salveaza(cheie: str, text: str) -> None:
    global _disponibile
    depozit.scrie_bytes(f"{DOSAR}/{cheie}.txt", text.encode("utf-8"), "text/plain; charset=utf-8")
    with _lock:
        _texte[cheie] = text
        _disponibile = None


def disponibile() -> list[str]:
    """Modulele încărcate pe server, în ordinea manualelor."""
    global _disponibile
    with _lock:
        if _disponibile is not None:
            return list(_disponibile)
    try:
        nume = {Path(i.get("name", "")).stem for i in depozit.listeaza(DOSAR)}
    except Exception:
        return []
    lista = [m for m in MODULE if m in nume]
    with _lock:
        _disponibile = lista
    return list(lista)


def text(cheie: str) -> str:
    with _lock:
        if cheie in _texte:
            return _texte[cheie]
    date = depozit.citeste_bytes(f"{DOSAR}/{cheie}.txt")
    t = date.decode("utf-8") if date else ""
    if t:
        with _lock:
            _texte[cheie] = t
    return t


def bloc(module: list[str]) -> str:
    """Textul modulelor alese, fiecare sub numele lui, pentru promptul asistentului."""
    parti = []
    for m in module:
        t = text(m) if m in MODULE else ""
        if t:
            parti.append(f"=== MANUAL CHARISMA ERP CORE — {MODULE[m]} ===\n{t}")
    return "\n\n".join(parti)


def propune(titluri: list[str]) -> list[str]:
    """Modulele care par legate de subiectele din agendă (Modul General e mereu util)."""
    text_agenda = _fara_diacritice(" ".join(titluri))
    alese = [m for m, cuv in _CUVINTE.items() if any(c in text_agenda for c in cuv)]
    if alese and "general" not in alese:
        alese.insert(0, "general")
    return alese
