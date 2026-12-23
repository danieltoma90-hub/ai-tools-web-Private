# -*- coding: utf-8 -*-
"""Contextul ședinței din minutele anterioare și din documentele încărcate: lista minutelor de bifat,
textul care intră (minuta generată, nu transcrierea), locul împărțit drept între documente,
documentele altor conturi oprite, iar discuția și corelările care caută și în ele.
Storage și Claude sunt simulați; niciun apel nu pleacă în rețea."""
from docx import Document
import pytest

import acces
import claude
import storage
from asistent import ai, context_db, depozit
from asistent import sesiune as ses
from auth import verify_token
from main import app

EMAIL = "daniel.toma@totalsoft.ro"
P = "/api/asistent-minuta"
ORNEK = {"id": "ornek-gida", "nume": "Örnek Gıda", "tara": "TR"}
ALT = {"id": "alt-client", "nume": "Alt Client", "tara": "RO"}


@pytest.fixture
def depozit_memorie(monkeypatch):
    store: dict[str, bytes] = {}
    monkeypatch.setattr(depozit, "citeste_bytes", lambda cale: store.get(cale))
    monkeypatch.setattr(depozit, "scrie_bytes", lambda cale, date, ct="": store.__setitem__(cale, bytes(date)))
    monkeypatch.setattr(ses, "_sesiuni", {})
    monkeypatch.setattr(ses, "_segmente", {})
    monkeypatch.setattr(ses, "_rt", {})
    monkeypatch.setattr(ses, "SALVARE_LA_S", 0)
    monkeypatch.setattr(storage, "list_files", lambda tool=None: [])
    return store


@pytest.fixture
def utilizator():
    app.dependency_overrides[verify_token] = lambda: {"id": "u1", "email": EMAIL}
    yield
    app.dependency_overrides.clear()


@pytest.fixture
def cereri_claude(monkeypatch):
    cereri = []

    async def raspunde(intrebare, **kw):
        cereri.append({"intrebare": intrebare, **kw})
        return claude.Raspuns("Aprobarea o face directorul [2026-11-05 · Depozite].", "end_turn")

    monkeypatch.setattr(claude, "raspunde", raspunde)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    return cereri


def _seg(n, v, start, text):
    return {"n": n, "v": v, "start": start, "end": start + 4000, "limba": "tr", "text": text, "sursa": "online"}


def _minuta(nume):
    return {"filename": f"{nume}.docx", "storage_path": f"asistent-minuta/{EMAIL}/{nume}.docx", "creat": "2026-11-05T12:00:00"}


def _sesiune(partener, subiect, *, stare="finala", creat="2026-11-05T10:00:00", minute=None, pentru_minuta=None,
             segmente=None, context=None):
    """O ședință salvată în depozit și trecută în indexul utilizatorului."""
    s = ses.noua(EMAIL, partener, subiect, context=context)
    s.update({"creat": creat, "stare": stare, "minute": minute or [], "pentru_minuta": pentru_minuta or []})
    baza = depozit.cale_sesiune(EMAIL, s["id"])
    depozit.scrie_json(f"{baza}/sesiune.json", s)
    if segmente is not None:
        depozit.scrie_json(f"{baza}/final.json", {"segmente": segmente})
    ses.actualizeaza_index(s)
    return s


def _doc_sesiune(s):
    return {"id": f"ses:{s['id']}", "tip": "minută (asistent)", "sursa": "sesiune", "cale": s["id"],
            "nume": f"{s['creat'][:10]} · {s['subiect']}"}


def _docx(cale, *paragrafe):
    d = Document()
    for p in paragrafe:
        d.add_paragraph(p)
    d.save(cale)
    return cale


# ── lista minutelor de bifat ────────────────────────────────────────────────

def test_lista_minutelor_pune_intai_partenerul_sedintei(depozit_memorie):
    veche = _sesiune(ORNEK, "Depozite", creat="2026-11-05T10:00:00", minute=[_minuta("Minuta_Depozite")])
    ciorna = _sesiune(ORNEK, "Fluxul de aprobare", stare="ciorna", creat="2026-11-12T10:00:00")
    straina = _sesiune(ALT, "Contabilitate", creat="2026-11-20T10:00:00", minute=[_minuta("Minuta_Alt")])
    _sesiune(ORNEK, "Încă în pregătire", stare="pregatire", creat="2026-11-21T10:00:00")
    curenta = _sesiune(ORNEK, "Azi", stare="pregatire", creat="2026-11-22T10:00:00")

    lista = context_db.minute(EMAIL, ORNEK, curenta["id"])

    # cele cu partenerul ședinței întâi, fiecare grup de la cea mai nouă; fără cele goale și fără ședința de azi
    assert [x["cale"] for x in lista] == [ciorna["id"], veche["id"], straina["id"]]
    assert [x["acelasi_partener"] for x in lista] == [True, True, False]
    assert all(x["sursa"] == "sesiune" and x["id"] == f"ses:{x['cale']}" for x in lista)
    assert lista[1]["tip"] == "minută (asistent)" and lista[0]["tip"] == "ședință"
    assert lista[1]["nume"] == "2026-11-05 · Depozite"
    assert lista[2]["nume"] == "2026-11-20 · Alt Client · Contabilitate"  # partenerul, doar când e altul
    assert lista[0]["stare"] == "ciorna" and lista[1]["minute"] == 1


async def test_ruta_listei_de_minute(client, utilizator, depozit_memorie):
    p = (await client.post(f"{P}/parteneri", json={"nume": "Örnek Gıda", "tara": "TR"})).json()
    veche = _sesiune({"id": p["id"], "nume": p["nume"], "tara": "TR"}, "Depozite", minute=[_minuta("M1")])
    s = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Azi"})).json()

    r = await client.get(f"{P}/sesiuni/{s['id']}/context/minute")

    assert r.status_code == 200
    assert [x["cale"] for x in r.json()["minute"]] == [veche["id"]]


async def test_pornirea_rapida_pune_in_context_si_sedinta_anterioara(client, utilizator, depozit_memorie):
    p = (await client.post(f"{P}/parteneri", json={"nume": "Örnek Gıda", "tara": "TR"})).json()
    incarcat = {"id": "up:x", "tip": "încărcat", "sursa": "incarcat", "cale": "x/context/oferta.pdf", "nume": "oferta.pdf"}
    veche = _sesiune({"id": p["id"], "nume": p["nume"], "tara": "TR"}, "Depozite", minute=[_minuta("M1")],
                     context=[incarcat])

    s = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Azi",
                                                 "din_sesiune": veche["id"]})).json()

    docs = s["context"]["documente"]
    assert [d["id"] for d in docs] == ["up:x", f"ses:{veche['id']}"]
    assert docs[1]["tip"] == "minută (asistent)" and docs[1]["cale"] == veche["id"]


# ── ce intră din fiecare document ───────────────────────────────────────────

def test_minuta_generata_intra_in_context_in_locul_transcrierii(depozit_memorie, monkeypatch, tmp_path):
    sursa = _docx(tmp_path / "m.docx", "Decizie: aprobarea peste buget o face directorul financiar.",
                  "Acțiune: Ahmet trimite matricea de aprobare.")
    cerute = []

    def descarca(cale):
        cerute.append(cale)
        copie = tmp_path / f"copie-{len(cerute)}.docx"
        copie.write_bytes(sursa.read_bytes())
        return copie

    monkeypatch.setattr(storage, "download_document", descarca)
    s = _sesiune(ORNEK, "Fluxul de aprobare", minute=[_minuta("Minuta_veche"), _minuta("Minuta_noua")],
                 pentru_minuta=[{"tip": "decizie", "text": "notat în ședință", "ms": 0}],
                 segmente=[_seg(1, "V1", 1000, "Onay akışını konuşacağız uzun uzun")])

    text = context_db.text_documente(EMAIL, [_doc_sesiune(s)])

    assert "aprobarea peste buget o face directorul financiar" in text and "matricea de aprobare" in text
    assert "Onay akışını" not in text  # minuta, nu transcrierea brută
    assert cerute == [f"asistent-minuta/{EMAIL}/Minuta_noua.docx"]  # ultima minută generată
    assert "Örnek Gıda" in text and "2026-11-05" in text  # cu cine și când


def test_fara_minuta_intra_notitele_si_transcrierea(depozit_memorie, monkeypatch):
    def lipsa(cale):
        raise FileNotFoundError(cale)

    monkeypatch.setattr(storage, "download_document", lipsa)  # minuta a fost ștearsă din Repository
    s = _sesiune(ORNEK, "Depozite", minute=[_minuta("Stearsa")],
                 pentru_minuta=[{"tip": "decizie", "text": "Bugetul îl aprobă directorul", "ms": 0}],
                 segmente=[_seg(1, "V1", 1000, "Depo transferi onaylı")])

    text = context_db.text_documente(EMAIL, [_doc_sesiune(s)])

    assert "Bugetul îl aprobă directorul" in text and "Depo transferi onaylı" in text


def test_locul_din_context_se_imparte_drept_intre_documente(depozit_memorie, monkeypatch):
    monkeypatch.setattr(context_db, "MAX_TOTAL", 1000)
    monkeypatch.setattr(context_db, "MAX_PE_DOCUMENT", 900)
    dosar = f"{depozit.proprietar(EMAIL)}/s/20261122-100000-abcdef/context"
    texte = {"scurt.txt": ("SCURT " * 15).strip()}
    for i in (2, 3):
        texte[f"lung{i}.txt"] = f"INCEPUT-{i} " + "x" * 2000 + f" SFARSIT-{i}"
    docs = []
    for nume, text in texte.items():
        depozit_memorie[f"{dosar}/{nume}"] = text.encode("utf-8")
        docs.append({"id": f"up:{nume}", "tip": "încărcat", "sursa": "incarcat", "cale": f"{dosar}/{nume}", "nume": nume})

    text = context_db.text_documente(EMAIL, docs)

    # toate trei intră: cel scurt întreg, cele lungi în părți egale, cu începutul și sfârșitul păstrate
    assert text.count("--- încărcat:") == 3
    assert texte["scurt.txt"] in text
    for i in (2, 3):
        assert f"INCEPUT-{i}" in text and f"SFARSIT-{i}" in text
    assert text.count("scurtat") >= 2
    assert len(text) < 1000 + 400  # bugetul, plus antetele și semnele tăieturii


def test_documentele_altui_cont_nu_intra_in_context(depozit_memorie, monkeypatch, tmp_path):
    strain = "altcineva@x.ro/s/20261101-100000-abcdef/context/secret.txt"
    depozit_memorie[strain] = b"SECRET DIN ALT CONT"
    al_meu = f"{depozit.proprietar(EMAIL)}/s/20261122-100000-abcdef/context/al-meu.txt"
    depozit_memorie[al_meu] = b"DOCUMENTUL MEU"

    def descarca(cale):
        f = tmp_path / "repo.txt"
        f.write_text("SECRET DIN REPOSITORY", encoding="utf-8")
        return f

    monkeypatch.setattr(storage, "download_document", descarca)
    monkeypatch.setattr(acces, "acces_la_tool", lambda email, tool, cfg=None: tool != "minuta")
    docs = [
        {"id": "up:1", "tip": "încărcat", "sursa": "incarcat", "cale": strain, "nume": "secret.txt"},
        {"id": "ses:1", "tip": "ședință", "sursa": "sesiune", "cale": "../../altcineva@x.ro/s/20261101-100000-abcdef",
         "nume": "ședința altcuiva"},
        {"id": "doc:1", "tip": "minută", "sursa": "repository", "cale": "minuta/altcineva@x.ro/secret.txt",
         "nume": "secret.txt"},
        {"id": "up:2", "tip": "încărcat", "sursa": "incarcat", "cale": al_meu, "nume": "al-meu.txt"},
    ]

    text = context_db.text_documente(EMAIL, docs)

    assert "SECRET" not in text
    assert "DOCUMENTUL MEU" in text


# ── discuția și corelările caută și în context ──────────────────────────────

BLOC_DOCS = "--- minută (asistent): 2026-11-05 · Depozite ---\nDecizie: aprobarea o face directorul."


def _intrebare(text, cu_manual=False):
    return {"id": "q1", "intrebare": text, "raspuns": "", "stare": "in_curs", "cu_manual": cu_manual}


async def test_discutia_cauta_si_in_minutele_si_documentele_din_context(depozit_memorie, cereri_claude):
    s = ses.noua(EMAIL, ORNEK, "Azi")
    item = _intrebare("Ce am decis data trecută despre aprobări?")

    await ai.raspunde_intrebarii(s, item, ai.text_bloc_context(s, BLOC_DOCS, None))

    cerere = cereri_claude[0]
    assert "aprobarea o face directorul" in cerere["blocuri"][0]["text"]
    instr = cerere["intrebare"]
    assert "minutele anterioare" in instr and "documentele încărcate" in instr
    assert item["stare"] == "gata"


async def test_intrebarea_din_manual_primeste_si_contextul(depozit_memorie, cereri_claude, monkeypatch):
    monkeypatch.setattr(ai.manuale, "bloc", lambda module: "MANUALUL CHARISMA")
    monkeypatch.setattr(ai.manuale, "disponibile", lambda: ["general"])
    s = ses.noua(EMAIL, ORNEK, "Azi")
    s["setari"].update({"manuale": True, "module_manuale": ["general"]})
    item = _intrebare("Cum se face aprobarea în Charisma?", cu_manual=True)

    await ai.raspunde_intrebarii(s, item, ai.text_bloc_context(s, BLOC_DOCS, None))

    texte = [b["text"] for b in cereri_claude[0]["blocuri"]]
    assert texte[0] == "MANUALUL CHARISMA"  # manualul rămâne primul: cache-ul lui e comun cu cardurile din manual
    assert any("aprobarea o face directorul" in t for t in texte[1:])
    assert all(b.get("cache_control") for b in cereri_claude[0]["blocuri"])


def test_corelarile_se_cer_si_din_documentele_incarcate(depozit_memorie):
    s = ses.noua(EMAIL, ORNEK, "Azi")

    instr = ai._instructiune_scanare(s, "rutina", 0)

    assert "documentele încărcate" in instr
    assert ai.TIPURI_CARD["discutie_anterioara"] == "Apare în minutele sau documentele anterioare"
