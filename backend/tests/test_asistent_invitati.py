# -*- coding: utf-8 -*-
"""Invitații unei ședințe live: intră cu linkul ședinței, fără cont, și văd doar traducerea, fiecare în
limba lui.

Gazda deschide linkul din pagina ședinței. Cine îl are intră cu un nume (opțional) și își alege limba;
citește firul limbii lui cu un bilet semnat, direct de la backend (fără proxy-ul Vercel). Ce alege unul nu
schimbă ce vede altul. Linkul ține cât ține ședința: „Link nou” îl schimbă, „Oprește” îl închide, iar la
încheiere dispare. Despre invitați nu se salvează nimic. Storage, Soniox și Claude sunt simulați; nimic nu
pleacă în rețea."""
import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import patch

import pytest

import acces
from asistent import depozit, invitati as inv, soniox
from asistent import final as fin
from asistent import sesiune as ses
from auth import verify_token
from main import app

GAZDA = "daniel.toma@totalsoft.ro"
ION = "ion@totalsoft.ro"
P = "/api/asistent-minuta"
T = "/api/traducere-live"
TITLU = "Örnek Gıda — Fluxul de aprobare"


@pytest.fixture
def depozit_memorie(monkeypatch):
    store: dict[str, bytes] = {}
    monkeypatch.setattr(depozit, "citeste_bytes", lambda cale: store.get(cale))
    monkeypatch.setattr(depozit, "scrie_bytes", lambda cale, date, ct="": store.__setitem__(cale, bytes(date)))
    monkeypatch.setattr(depozit, "listeaza", lambda dosar: [])
    monkeypatch.setattr(depozit, "url_incarcare", lambda cale: {"cale": cale, "signed_url": f"https://up/{cale}", "token": "t"})
    monkeypatch.setattr(ses, "_sesiuni", {})
    monkeypatch.setattr(ses, "_segmente", {})
    monkeypatch.setattr(ses, "_rt", {})
    monkeypatch.setattr(ses, "SALVARE_LA_S", 0)
    monkeypatch.setattr(inv, "_fire", {})
    # semnalele citirilor care așteaptă țin de bucla testului: fiecare test pornește fără ele
    monkeypatch.setattr(inv, "_semnale", {}, raising=False)
    return store


@pytest.fixture
def ceas(monkeypatch):
    t = [1000.0]
    monkeypatch.setattr(inv, "_acum", lambda: t[0])
    return t


def ca(email: str) -> None:
    app.dependency_overrides[verify_token] = lambda: {"id": email, "email": email}


@pytest.fixture(autouse=True)
def _fara_utilizator():
    yield
    app.dependency_overrides.clear()


async def _sesiune_live(client) -> str:
    ca(GAZDA)
    p = (await client.post(f"{P}/parteneri", json={"nume": "Örnek Gıda", "tara": "TR"})).json()
    sid = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Fluxul de aprobare"})).json()["id"]
    await client.patch(f"{P}/sesiuni/{sid}", json={"setari": {"limba_start": "tr", "traducere": "ro"}})
    s = (await client.post(f"{P}/sesiuni/{sid}/porneste", json={"sursa": "live", "acord": True})).json()
    assert s["stare"] == "live"
    return sid


async def _deschide_link(client, sid: str) -> str:
    ca(GAZDA)
    r = await client.post(f"{P}/sesiuni/{sid}/link")
    assert r.status_code == 200, r.text
    return r.json()["link"]["cod"]


async def _cu_link(client) -> tuple[str, str]:
    sid = await _sesiune_live(client)
    return sid, await _deschide_link(client, sid)


async def _intra(client, sid: str, cod: str, nume: str = "", id_: str = "") -> dict:
    app.dependency_overrides.clear()  # invitatul n-are cont: doar linkul
    r = await client.post(f"{T}/link/{sid}/bilet", json={"cod": cod, "nume": nume, "id": id_})
    assert r.status_code == 200, r.text
    return r.json()


async def _bilet_gazda(client, sid: str) -> str:
    ca(GAZDA)
    r = await client.post(f"{P}/sesiuni/{sid}/invitati/bilet")
    assert r.status_code == 200, r.text
    return r.json()["bilet"]


def _linie(k: int, text: str, trad: str, limba: str = "ro", ms: int = 1000) -> dict:
    return {"k": k, "text": text, "trad": trad, "limba": limba, "ms": ms}


async def _trimite(client, sid: str, bilet: str, limbi: dict, stare: str = "live") -> dict:
    app.dependency_overrides.clear()  # gazda trimite direct, fără sesiunea Supabase: doar biletul
    r = await client.post(f"{T}/fir/{sid}", params={"bilet": bilet}, json={"stare": stare, "limbi": limbi})
    assert r.status_code == 200, r.text
    return r.json()


async def _citeste(client, sid: str, bilet: str, limba: str, dupa: int = 0, limbi: str | None = None,
                   v: str | None = None, asteapta: float | None = None):
    app.dependency_overrides.clear()  # invitatul citește direct, doar cu biletul
    params = {"bilet": bilet, "limba": limba, "dupa": dupa}
    if limbi is not None:  # pagina cu două coloane spune la fiecare citire ce limbi arată
        params["limbi"] = limbi
    if v is not None:  # amprenta primită la citirea dinainte
        params["v"] = v
    if asteapta is not None:  # cât poate aștepta pe server o noutate
        params["asteapta"] = asteapta
    return await client.get(f"{T}/fir/{sid}", params=params)


async def _incheie(client, sid: str, monkeypatch) -> None:
    async def finalizeaza(s, la_pas):
        return {}

    monkeypatch.setattr(fin, "finalizeaza", finalizeaza)
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/incheie")).status_code == 200


def _salvata(store: dict, sid: str) -> dict:
    """Ședința așa cum stă în Storage."""
    return json.loads(store[f"{depozit.cale_sesiune(GAZDA, sid)}/sesiune.json"])


# ── conturile nu mai au nimic de-a face cu traducerea ──────────────────────

def test_traducerea_live_nu_mai_cere_cont():
    """Invitații intră cu linkul ședinței: nu mai există un modul „Traducere live” pentru conturi."""
    assert "traducere-live" not in acces.MODULE
    cfg = acces.valideaza(acces.config_implicita())
    grup = next(g for g in cfg["grupuri"] if g["id"] == acces.FARA_ACCES)
    assert grup == {"id": acces.FARA_ACCES, "nume": "Fără acces", "module": []}


def test_contul_din_afara_firmei_fara_grup_nu_vede_nimic():
    """Conturile din afara @totalsoft.ro se fac doar de mână. Până le pune adminul într-un grup nu primesc
    grupul implicit (Minută, cu documentele colegilor), ci „Fără acces”."""
    cfg = acces.valideaza(acces.config_implicita())
    assert acces.grup_al("client@firma.com.tr", cfg)["id"] == acces.FARA_ACCES
    assert acces.module_permise("Client@Firma.com.tr", cfg) == []
    # colegii fără grup rămân în grupul implicit, iar un cont extern pus de admin într-un grup rămâne acolo
    assert acces.grup_al("coleg@totalsoft.ro", cfg)["id"] == acces.TOTALSOFT
    cfg["membri"]["client@firma.com.tr"] = acces.ERP
    assert acces.grup_al("client@firma.com.tr", cfg)["id"] == acces.ERP


def test_grupul_invitati_salvat_devine_fara_acces():
    """Configurația salvată cu grupul „Invitați” (modulul „Traducere live”) se citește fără eroare: grupul
    rămâne, pentru conturile din afara firmei, dar nu mai deschide nimic."""
    salvata = {"grupuri": [{"id": acces.ERP, "nume": "Echipa ERP", "module": ["*"]},
                           {"id": "invitati", "nume": "Invitați", "module": ["traducere-live"]}],
               "membri": {"ayse@client.com.tr": "invitati"}, "adaugate": ["invitati"]}
    cfg = acces.valideaza(salvata)
    assert cfg["grupuri"][1] == {"id": "invitati", "nume": "Fără acces", "module": []}
    assert acces.module_permise("ayse@client.com.tr", cfg) == []
    # un nume pus de administrator după aceea rămâne
    cfg["grupuri"][1]["nume"] = "Clienți"
    assert acces.valideaza(cfg)["grupuri"][1]["nume"] == "Clienți"


def test_grupul_fara_acces_apare_si_in_configuratiile_vechi():
    vechi = {"grupuri": [{"id": acces.ERP, "nume": "Echipa ERP", "module": ["*"]}], "membri": {}}
    cfg = acces.valideaza(vechi)
    assert [g["id"] for g in cfg["grupuri"]] == [acces.ERP, acces.FARA_ACCES]


def test_grupul_fara_acces_sters_de_administrator_nu_revine():
    cfg = acces.valideaza(acces.config_implicita())
    cfg["grupuri"] = [g for g in cfg["grupuri"] if g["id"] != acces.FARA_ACCES]
    assert all(g["id"] != acces.FARA_ACCES for g in acces.valideaza(cfg)["grupuri"])


async def test_pagina_utilizatori_arata_grupul_in_care_e_de_fapt_contul(client, monkeypatch):
    cfg = acces.valideaza(acces.config_implicita())
    monkeypatch.setattr(acces, "incarca_config", lambda fortat=False, strict=False: cfg)
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    ca(GAZDA)
    useri = [SimpleNamespace(id="u1", email="client@firma.com.tr", last_sign_in_at=None, banned_until=None),
             SimpleNamespace(id="u2", email="coleg@totalsoft.ro", last_sign_in_at=None, banned_until=None)]
    with patch("acces.utilizatori_supabase", return_value=useri):
        r = await client.get("/api/acces/config")
    assert r.status_code == 200, r.text
    grup = {u["email"]: (u["grup"], u["explicit"]) for u in r.json()["utilizatori"]}
    assert grup == {"client@firma.com.tr": (acces.FARA_ACCES, False), "coleg@totalsoft.ro": (acces.TOTALSOFT, False)}


async def test_invitatiile_pe_email_nu_mai_exista(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/invitati", json={"email": "ayse@client.com.tr"})).status_code in (404, 405)
    assert (await client.get(f"{T}/sedinte")).status_code == 404


# ── linkul ședinței ─────────────────────────────────────────────────────────

async def test_linkul_se_deschide_doar_cat_sedinta_e_live(client, depozit_memorie):
    ca(GAZDA)
    p = (await client.post(f"{P}/parteneri", json={"nume": "Örnek Gıda", "tara": "TR"})).json()
    nepornita = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Încă nepornită"})).json()["id"]
    assert (await client.post(f"{P}/sesiuni/{nepornita}/link")).status_code == 409
    sid = await _sesiune_live(client)
    r = (await client.post(f"{P}/sesiuni/{sid}/link")).json()
    assert len(r["link"]["cod"]) >= 20 and r["invitati"] == []
    # linkul se salvează cu ședința: după o repornire a serverului, invitații reintră cu el
    assert _salvata(depozit_memorie, sid)["link"]["cod"] == r["link"]["cod"]


async def test_doar_gazda_deschide_si_inchide_linkul(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ca(ION)
    assert (await client.post(f"{P}/sesiuni/{sid}/link")).status_code == 404
    assert (await client.delete(f"{P}/sesiuni/{sid}/link")).status_code == 404
    assert (await client.delete(f"{P}/sesiuni/{sid}/invitati/abcdefghijkl")).status_code == 404


async def test_invitatul_intra_cu_linkul_fara_cont(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    app.dependency_overrides.clear()
    r = await client.post(f"{T}/link/{sid}", json={"cod": cod})
    assert r.status_code == 200, r.text
    assert r.json() == {"titlu": TITLU, "gazda": "Daniel Toma", "stare": "live"}
    intrare = await _intra(client, sid, cod, nume="Ayşe")
    assert intrare["id"] and intrare["nume"] == "Ayşe" and intrare["titlu"] == TITLU
    r = await _citeste(client, sid, intrare["bilet"], "tr")
    assert r.status_code == 200 and r.json()["stare"] == "live"


async def test_linkul_gresit_nu_deschide_nimic(client, depozit_memorie):
    sid, cod = await _cu_link(client)
    app.dependency_overrides.clear()
    for gresit in ("", "x" * 24, cod[:-1] + ("A" if cod[-1] != "A" else "B"), "ş" * 24):
        assert (await client.post(f"{T}/link/{sid}", json={"cod": gresit})).status_code == 403
        assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": gresit})).status_code == 403
    # o ședință care nu e în memorie: nepornită, sau serverul abia a repornit și gazda n-a revenit
    assert (await client.post(f"{T}/link/20990101-000000-abcdef/bilet", json={"cod": cod})).status_code == 404


async def test_linkul_nou_il_inchide_pe_cel_vechi(client, depozit_memorie, ceas):
    sid, vechi = await _cu_link(client)
    ayse = await _intra(client, sid, vechi, nume="Ayşe")
    await _citeste(client, sid, ayse["bilet"], "tr")
    nou = await _deschide_link(client, sid)
    assert nou != vechi
    app.dependency_overrides.clear()
    assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": vechi})).status_code == 403
    r = await _citeste(client, sid, ayse["bilet"], "tr")
    assert r.status_code == 403 and "Linkul nu mai e valabil" in r.json()["detail"]
    raspuns = await _trimite(client, sid, await _bilet_gazda(client, sid), {})
    assert raspuns["invitati"] == [] and raspuns["cerute"] == []
    assert (await _intra(client, sid, nou, nume="Ayşe"))["bilet"]


async def test_linkul_oprit_nu_mai_lasa_pe_nimeni(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod)
    ca(GAZDA)
    r = await client.delete(f"{P}/sesiuni/{sid}/link")
    assert r.status_code == 200 and r.json() == {"link": None, "invitati": []}
    assert _salvata(depozit_memorie, sid)["link"] is None
    assert (await _citeste(client, sid, ayse["bilet"], "tr")).status_code == 403
    assert (await client.post(f"{T}/link/{sid}", json={"cod": cod})).status_code == 403


async def test_gazda_scoate_un_invitat(client, depozit_memorie, ceas):
    """Fără cont nu există o identitate: cel scos nu mai citește cu biletul lui și nu mai intră cu el, dar
    linkul îl lasă să revină ca invitat nou. Pentru o oprire sigură, gazda dă „Link nou”."""
    sid, cod = await _cu_link(client)
    ayse, john = await _intra(client, sid, cod, nume="Ayşe"), await _intra(client, sid, cod, nume="John")
    ca(GAZDA)
    r = (await client.delete(f"{P}/sesiuni/{sid}/invitati/{ayse['id']}")).json()
    assert [i["nume"] for i in r["invitati"]] == ["John"]
    r = await _citeste(client, sid, ayse["bilet"], "tr")
    assert r.status_code == 403 and r.json()["detail"] == "Gazda te-a scos din ședință."
    app.dependency_overrides.clear()
    assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": cod, "id": ayse["id"]})).status_code == 403
    assert (await _citeste(client, sid, john["bilet"], "en")).status_code == 200


async def test_cel_mult_20_de_invitati_conectati(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    for _ in range(inv.MAX_INVITATI):
        await _intra(client, sid, cod)
    assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": cod})).status_code == 429
    ceas[0] += inv.PREZENT_S + 1  # au plecat toți: locurile se eliberează
    assert (await _intra(client, sid, cod))["bilet"]


async def test_numele_invitatilor(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod, nume="  Ayşe \n Yılmaz\x07 ")
    await _intra(client, sid, cod)
    await _intra(client, sid, cod, nume="   ")
    await _intra(client, sid, cod, nume="x" * 200)
    await _citeste(client, sid, ayse["bilet"], "tr")
    raspuns = await _trimite(client, sid, await _bilet_gazda(client, sid), {})
    assert [(i["nume"], i["limba"], i["conectat"]) for i in raspuns["invitati"]] == [
        ("Ayşe Yılmaz", "tr", True), ("Invitat 2", "", True), ("Invitat 3", "", True), ("x" * inv.MAX_NUME, "", True)]
    assert raspuns["cerute"] == ["tr"]  # cine nu și-a ales încă limba nu deschide niciun flux


async def test_despre_invitati_nu_se_salveaza_nimic(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod, nume="Ayşe Yılmaz")
    await _citeste(client, sid, ayse["bilet"], "tr")
    await _trimite(client, sid, await _bilet_gazda(client, sid),
                   {"tr": {"linii": [_linie(1, "Bună ziua", "Merhaba")], "deschis": None}})
    await ses.salveaza(ses._sesiuni[sid], fortat=True)
    salvata = _salvata(depozit_memorie, sid)
    text = json.dumps(salvata, ensure_ascii=False)
    assert "Ayşe" not in text and ayse["id"] not in text and "Merhaba" not in text
    assert "invitati" not in salvata


async def test_lista_de_emailuri_din_versiunea_veche_se_sterge(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ses._sesiuni[sid]["invitati"] = [{"email": "ayse@client.com.tr", "adaugat": "2026-12-21T10:00:00+00:00"}]
    await _deschide_link(client, sid)
    assert "invitati" not in _salvata(depozit_memorie, sid)


async def test_dupa_incheiere_linkul_dispare(client, depozit_memorie, ceas, monkeypatch):
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod, nume="Ayşe")
    await _citeste(client, sid, ayse["bilet"], "tr")
    await _trimite(client, sid, await _bilet_gazda(client, sid), {"tr": {"linii": [_linie(1, "a", "A")], "deschis": None}})
    await _incheie(client, sid, monkeypatch)
    r = (await _citeste(client, sid, ayse["bilet"], "tr", 0)).json()
    assert r["stare"] == "incheiata" and r["linii"] == [] and r["deschis"] is None
    assert inv._fire[sid]["prezenta"] == {}  # citirea de după încheiere nu-l mai trece printre prezenți
    assert ses._sesiuni[sid]["link"] is None and _salvata(depozit_memorie, sid)["link"] is None
    # biletul expiră și după încheiere: pagina invitatului cere altul și află că ședința s-a încheiat
    app.dependency_overrides.clear()
    assert (await client.post(f"{T}/link/{sid}", json={"cod": cod})).status_code == 410
    assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": cod, "id": ayse["id"]})).status_code == 410


async def test_dupa_repornirea_serverului_invitatii_reintra_cu_acelasi_link(client, depozit_memorie, ceas, monkeypatch):
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod, nume="Ayşe")
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A"), _linie(2, "b", "B")], "deschis": None}})
    vazut = (await _citeste(client, sid, ayse["bilet"], "tr")).json()["ver"]
    # repornirea: memoria se golește, iar biletele semnate cu cheia veche nu mai sunt bune
    for modul, nume in ((ses, "_sesiuni"), (ses, "_segmente"), (ses, "_rt"), (inv, "_fire")):
        monkeypatch.setattr(modul, nume, {})
    monkeypatch.setattr(inv, "_secret", b"alta-cheie-dupa-repornire-0123456")
    assert (await _citeste(client, sid, ayse["bilet"], "tr")).status_code == 401
    app.dependency_overrides.clear()
    assert (await client.post(f"{T}/link/{sid}/bilet", json={"cod": cod})).status_code == 404  # gazda n-a revenit încă
    ca(GAZDA)
    assert (await client.get(f"{P}/sesiuni/{sid}")).status_code == 200  # pagina gazdei aduce ședința înapoi
    ayse = await _intra(client, sid, cod, nume="Ayşe", id_=ayse["id"])
    await _citeste(client, sid, ayse["bilet"], "tr", vazut)
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(3, "c", "C")], "deschis": None}})
    # firul a luat-o de la capăt: versiunea văzută înainte de repornire nu ascunde frazele noi
    assert [x["k"] for x in (await _citeste(client, sid, ayse["bilet"], "tr", vazut)).json()["linii"]] == [3]


# ── firul fiecărei limbi ────────────────────────────────────────────────────

async def test_fiecare_invitat_vede_doar_limba_lui(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_ayse = (await _intra(client, sid, cod, nume="Ayşe"))["bilet"]
    b_john = (await _intra(client, sid, cod, nume="John"))["bilet"]
    b_gazda = await _bilet_gazda(client, sid)

    r = (await _citeste(client, sid, b_ayse, "tr")).json()
    assert r["linii"] == [] and r["pornita"] is False  # gazda n-a deschis încă fluxul turc
    (await _citeste(client, sid, b_john, "en")).json()
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert sorted(raspuns["cerute"]) == ["en", "tr"]
    assert {i["nume"]: i["limba"] for i in raspuns["invitati"]} == {"Ayşe": "tr", "John": "en"}

    await _trimite(client, sid, b_gazda, {
        "tr": {"linii": [_linie(1, "Bună ziua tuturor", "Herkese merhaba")], "deschis": {"text": "Începem cu", "trad": "", "limba": "ro"}},
        "en": {"linii": [_linie(1, "Bună ziua tuturor", "Hello everyone")], "deschis": None},
    })
    r = (await _citeste(client, sid, b_ayse, "tr")).json()
    assert r["pornita"] is True and r["stare"] == "live" and r["gazda_activa"] is True
    assert [(x["text"], x["trad"]) for x in r["linii"]] == [("Bună ziua tuturor", "Herkese merhaba")]
    assert r["deschis"]["text"] == "Începem cu"
    r_en = (await _citeste(client, sid, b_john, "en")).json()
    assert [x["trad"] for x in r_en["linii"]] == ["Hello everyone"] and r_en["deschis"] is None

    # nimic nou de la ultima versiune văzută
    ver = r["ver"]
    assert (await _citeste(client, sid, b_ayse, "tr", ver)).json()["linii"] == []
    # traducerea întârziată a unei fraze deja trimise ajunge și ea
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "Bună ziua tuturor", "Herkese merhaba, hoş geldiniz")], "deschis": None}})
    r = (await _citeste(client, sid, b_ayse, "tr", ver)).json()
    assert [x["trad"] for x in r["linii"]] == ["Herkese merhaba, hoş geldiniz"]


async def test_invitatul_vede_textul_de_cand_a_intrat(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A"), _linie(2, "b", "B")], "deschis": None}})
    b_ayse = (await _intra(client, sid, cod))["bilet"]
    assert (await _citeste(client, sid, b_ayse, "tr")).json()["linii"] == []
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(3, "c", "C")], "deschis": None}})
    assert [x["k"] for x in (await _citeste(client, sid, b_ayse, "tr")).json()["linii"]] == [3]
    # pagina reîncărcată (de la 0) aduce tot ce a văzut de când a intrat, nu mai mult
    assert [x["k"] for x in (await _citeste(client, sid, b_ayse, "tr", 0)).json()["linii"]] == [3]


async def test_gazda_reincarcata_continua_numerotarea(client, depozit_memorie, ceas):
    """După o reîncărcare a paginii gazdei, frazele noi nu au voie să ia numerele celor vechi."""
    sid = await _sesiune_live(client)
    b_gazda = await _bilet_gazda(client, sid)
    assert (await _trimite(client, sid, b_gazda, {}))["max_k"] == {}
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A"), _linie(2, "b", "B")], "deschis": None}})
    assert (await _trimite(client, sid, b_gazda, {}))["max_k"] == {"tr": 2}


async def test_limba_nu_mai_e_ceruta_cand_invitatul_pleaca(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod))["bilet"], await _bilet_gazda(client, sid)
    await _citeste(client, sid, b_ayse, "tr")
    assert (await _trimite(client, sid, b_gazda, {}))["cerute"] == ["tr"]
    ceas[0] += inv.PREZENT_S + 1
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["cerute"] == [] and raspuns["invitati"][0]["conectat"] is False


# ── două coloane: un invitat citește în două limbi ─────────────────────────

async def test_invitatul_cu_doua_coloane_cere_ambele_limbi(client, depozit_memorie, ceas):
    """Cele două coloane citesc fiecare limba ei, cu același bilet; gazda ține deschise ambele fluxuri,
    iar în lista ei invitatul apare o singură dată, cu ambele limbi, în ordinea coloanelor."""
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod, nume="Ayşe"))["bilet"], await _bilet_gazda(client, sid)
    await _citeste(client, sid, b_ayse, "tr", limbi="tr,en")
    await _citeste(client, sid, b_ayse, "en", limbi="tr,en")
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["cerute"] == ["en", "tr"]
    assert [(i["nume"], i["limba"], i["limbi"]) for i in raspuns["invitati"]] == [("Ayşe", "tr", ["tr", "en"])]

    # fiecare coloană primește doar limba ei
    await _trimite(client, sid, b_gazda, {
        "tr": {"linii": [_linie(1, "Bună ziua", "Merhaba")], "deschis": None},
        "en": {"linii": [_linie(1, "Bună ziua", "Hello")], "deschis": None},
    })
    tr = (await _citeste(client, sid, b_ayse, "tr", limbi="tr,en")).json()
    en = (await _citeste(client, sid, b_ayse, "en", limbi="tr,en")).json()
    assert [x["trad"] for x in tr["linii"]] == ["Merhaba"] and [x["trad"] for x in en["linii"]] == ["Hello"]
    assert tr["pornita"] is True and en["pornita"] is True


async def test_coloana_inchisa_nu_mai_cere_limba_ei(client, depozit_memorie, ceas):
    """Invitatul închide a doua coloană: limba ei nu mai e cerută de la citirea următoare, fără să
    aștepte ca invitatul să pară plecat."""
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod))["bilet"], await _bilet_gazda(client, sid)
    await _citeste(client, sid, b_ayse, "tr", limbi="tr,en")
    assert (await _trimite(client, sid, b_gazda, {}))["cerute"] == ["en", "tr"]
    await _citeste(client, sid, b_ayse, "tr", limbi="tr")
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["cerute"] == ["tr"] and raspuns["invitati"][0]["limbi"] == ["tr"]


async def test_limbile_coloanelor_sunt_curatate(client, depozit_memorie, ceas):
    """Limba citită intră mereu în listă, chiar dacă pagina n-o trimite; restul: doar tr, en, ro, fără
    dubluri, cel mult câte una pe coloană. O pagină veche, fără `limbi`, merge ca până acum."""
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod))["bilet"], await _bilet_gazda(client, sid)
    assert (await _citeste(client, sid, b_ayse, "en", limbi="xx,en,en,ro,tr")).status_code == 200
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["invitati"][0]["limbi"] == ["en", "ro"] and raspuns["cerute"] == ["en", "ro"]
    await _citeste(client, sid, b_ayse, "tr", limbi="en,ro")
    assert (await _trimite(client, sid, b_gazda, {}))["invitati"][0]["limbi"] == ["tr", "en"]
    await _citeste(client, sid, b_ayse, "ro")
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["invitati"][0]["limbi"] == ["ro"] and raspuns["invitati"][0]["limba"] == "ro" and raspuns["cerute"] == ["ro"]


async def test_pauza_si_gazda_tacuta(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod))["bilet"], await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {}, stare="pauza")
    assert (await _citeste(client, sid, b_ayse, "tr")).json()["stare"] == "pauza"
    ceas[0] += inv.GAZDA_TACUTA_S + 1
    assert (await _citeste(client, sid, b_ayse, "tr")).json()["gazda_activa"] is False


# ── citirea care așteaptă pe server ─────────────────────────────────────────
# Pagina invitatului trimite înapoi amprenta `v` primită la citirea dinainte și cât poate aștepta. Cât
# n-are nimic nou, cererea stă pe server; fraza trimisă de gazdă îi pleacă imediat, nu la citirea
# următoare. Paginile de dinainte, fără `asteapta`, primesc răspunsul pe loc, ca până acum.

DESCHIS = {"text": "Începem", "trad": "", "limba": "ro"}


async def _pregatit(client) -> tuple[str, str, str, str, dict]:
    """Ședință live cu link; Ayşe citește în turcă, gazda i-a trimis o frază și fraza deschisă."""
    sid, cod = await _cu_link(client)
    ayse = (await _intra(client, sid, cod, nume="Ayşe"))["bilet"]
    gazda = await _bilet_gazda(client, sid)
    await _citeste(client, sid, ayse, "tr")
    await _trimite(client, sid, gazda, {"tr": {"linii": [_linie(1, "Bună ziua", "Merhaba")], "deschis": DESCHIS}})
    r = (await _citeste(client, sid, ayse, "tr")).json()
    assert [x["k"] for x in r["linii"]] == [1] and r["deschis"] == DESCHIS
    return sid, cod, ayse, gazda, r


def _asteapta(client, sid: str, bilet: str, r: dict, cat: float = 5, limba: str = "tr", limbi: str | None = None):
    """Citirea următoare a paginii noi, pornită în fundal: cu amprenta și versiunea primite în `r`."""
    return asyncio.create_task(_citeste(client, sid, bilet, limba, r["ver"], limbi=limbi, v=r["v"], asteapta=cat))


async def test_citirea_poarta_amprenta_a_ce_vede_invitatul(client, depozit_memorie, ceas):
    sid, _, ayse, gazda, r = await _pregatit(client)
    assert isinstance(r["v"], str) and r["v"]
    assert (await _citeste(client, sid, ayse, "tr", r["ver"])).json()["v"] == r["v"]
    # semnul de viață al gazdei, fără nimic schimbat, n-o schimbă
    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS}})
    assert (await _citeste(client, sid, ayse, "tr", r["ver"])).json()["v"] == r["v"]
    # fraza deschisă care crește o schimbă
    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": {**DESCHIS, "text": "Începem cu"}}})
    assert (await _citeste(client, sid, ayse, "tr", r["ver"])).json()["v"] != r["v"]


@pytest.fixture
def fara_verificare(monkeypatch):
    """Doar semnalul gazdei poate trezi citirea: verificarea de rezervă vine abia după 10 s."""
    monkeypatch.setattr(inv, "VERIFICA_LA_S", 10.0, raising=False)


async def test_citirea_care_asteapta_primeste_fraza_deschisa_pe_loc(client, depozit_memorie, ceas, fara_verificare):
    sid, _, ayse, gazda, r = await _pregatit(client)
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.3)
    assert not citire.done()  # n-are nimic nou: așteaptă pe server
    deschis = {"text": "Începem cu limitele", "trad": "Limitlerle", "limba": "ro"}
    t0 = time.monotonic()
    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": deschis}})
    x = (await asyncio.wait_for(citire, 2)).json()
    assert time.monotonic() - t0 < 0.5
    assert x["deschis"] == deschis and x["linii"] == [] and x["v"] != r["v"]


async def test_citirea_care_asteapta_primeste_fraza_noua_pe_loc(client, depozit_memorie, ceas, fara_verificare):
    sid, _, ayse, gazda, r = await _pregatit(client)
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.3)
    t0 = time.monotonic()
    await _trimite(client, sid, gazda, {"tr": {"linii": [_linie(2, "Începem cu limitele", "Limitlerle başlıyoruz")], "deschis": None}})
    x = (await asyncio.wait_for(citire, 2)).json()
    assert time.monotonic() - t0 < 0.5
    assert [(l["k"], l["trad"]) for l in x["linii"]] == [(2, "Limitlerle başlıyoruz")] and x["deschis"] is None


async def test_fara_noutati_citirea_se_intoarce_la_limita(client, depozit_memorie, ceas):
    """Semnul de viață al gazdei și frazele altei limbi nu sunt noutăți pentru Ayşe: citirea ei stă până
    la limita cerută și se întoarce fără nimic nou, cu aceeași amprentă."""
    sid, cod, ayse, gazda, r = await _pregatit(client)
    john = (await _intra(client, sid, cod, nume="John"))["bilet"]
    await _citeste(client, sid, john, "en")
    t0 = time.monotonic()
    citire = _asteapta(client, sid, ayse, r, cat=0.8)
    await asyncio.sleep(0.2)
    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS},
                                        "en": {"linii": [_linie(1, "Bună ziua", "Hello")], "deschis": None}})
    x = (await asyncio.wait_for(citire, 3)).json()
    durata = time.monotonic() - t0
    assert 0.75 <= durata < 2, durata
    assert x["linii"] == [] and x["v"] == r["v"]


async def test_cu_noutati_necitite_raspunde_pe_loc(client, depozit_memorie, ceas):
    """Amprenta veche (ceva s-a schimbat de la citirea dinainte) sau fraze necitite: răspunsul pleacă
    imediat. Fără `asteapta` (paginile de dinainte) la fel, ca până acum."""
    sid, _, ayse, gazda, r = await _pregatit(client)
    for dupa, v, cat in ((r["ver"], "alta", 5), (0, r["v"], 5), (r["ver"], r["v"], None)):
        t0 = time.monotonic()
        raspuns = await asyncio.wait_for(_citeste(client, sid, ayse, "tr", dupa, v=v, asteapta=cat), 2)
        assert raspuns.status_code == 200 and time.monotonic() - t0 < 0.5, (dupa, v, cat)


async def test_doua_coloane_asteapta_fiecare_limba_ei(client, depozit_memorie, ceas, fara_verificare):
    """Aceeași pagină, două coloane, două citiri care așteaptă: fraza în engleză o trezește doar pe a ei."""
    sid, _, ayse, gazda, r = await _pregatit(client)
    r_en = (await _citeste(client, sid, ayse, "en", limbi="tr,en")).json()
    r_tr = (await _citeste(client, sid, ayse, "tr", r["ver"], limbi="tr,en")).json()
    tr = _asteapta(client, sid, ayse, r_tr, cat=1.0, limbi="tr,en")
    en = _asteapta(client, sid, ayse, r_en, limba="en", limbi="tr,en")
    await asyncio.sleep(0.2)
    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS},
                                        "en": {"linii": [_linie(1, "Bună ziua", "Hello")], "deschis": None}})
    x = (await asyncio.wait_for(en, 1)).json()
    assert [l["trad"] for l in x["linii"]] == ["Hello"] and x["pornita"] is True
    assert not tr.done()  # turca n-are nimic nou: rămâne la așteptare
    assert (await asyncio.wait_for(tr, 3)).json()["linii"] == []


async def test_linkul_nou_il_scoate_pe_loc_pe_cel_care_asteapta(client, depozit_memorie, ceas, fara_verificare):
    sid, _, ayse, gazda, r = await _pregatit(client)
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.2)
    t0 = time.monotonic()
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/link")).status_code == 200
    raspuns = await asyncio.wait_for(citire, 2)
    assert raspuns.status_code == 403 and time.monotonic() - t0 < 0.5


async def test_incheierea_ajunge_pe_loc_la_cel_care_asteapta(client, depozit_memorie, ceas, monkeypatch, fara_verificare):
    sid, _, ayse, gazda, r = await _pregatit(client)
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.2)
    t0 = time.monotonic()
    await _incheie(client, sid, monkeypatch)
    x = (await asyncio.wait_for(citire, 2)).json()
    assert x["stare"] == "incheiata" and time.monotonic() - t0 < 0.5


async def test_ciorna_si_gazda_tacuta_ajung_la_cel_care_asteapta(client, depozit_memorie, ceas, monkeypatch):
    """Ce nu trece prin firul invitaților (ședința oprită pentru moment, gazda care tace) se verifică
    din nou la fiecare `VERIFICA_LA_S` cât citirea așteaptă."""
    monkeypatch.setattr(inv, "VERIFICA_LA_S", 0.05, raising=False)
    sid, _, ayse, gazda, r = await _pregatit(client)
    assert r["gazda_activa"] is True
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.2)
    ceas[0] += inv.GAZDA_TACUTA_S + 1
    x = (await asyncio.wait_for(citire, 1)).json()
    assert x["gazda_activa"] is False and x["pornita"] is False

    await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS}})
    r = (await _citeste(client, sid, ayse, "tr", x["ver"])).json()
    assert r["gazda_activa"] is True
    citire = _asteapta(client, sid, ayse, r)
    await asyncio.sleep(0.2)
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 60000})).status_code == 200
    x = (await asyncio.wait_for(citire, 1)).json()
    assert x["stare"] == "asteptare" and x["pornita"] is False


async def test_asteptarea_are_o_limita(client, depozit_memorie, ceas, monkeypatch):
    monkeypatch.setattr(inv, "MAX_ASTEPTARE_S", 0.3, raising=False)
    sid, _, ayse, gazda, r = await _pregatit(client)
    t0 = time.monotonic()
    x = (await asyncio.wait_for(_asteapta(client, sid, ayse, r, cat=999), 3)).json()
    assert 0.25 <= time.monotonic() - t0 < 1.5 and x["v"] == r["v"]


async def test_citirea_lasata_de_pagina_nu_mai_cere_limba_inchisa(client, depozit_memorie, ceas, fara_verificare):
    """Ayşe închide coloana în engleză: pagina renunță la citirea ei, dar cererea rămâne pe server până
    o trezește o frază în engleză. Când se întoarce, nu mai scrie limbile de dinainte: engleza rămâne
    necerută, iar gazda nu-i ține fluxul deschis degeaba."""
    sid, _, ayse, gazda, r = await _pregatit(client)
    r_en = (await _citeste(client, sid, ayse, "en", limbi="tr,en")).json()
    lasata = _asteapta(client, sid, ayse, r_en, limba="en", limbi="tr,en")
    await asyncio.sleep(0.2)
    await _citeste(client, sid, ayse, "tr", r["ver"], limbi="tr")  # pagina citește de acum doar turca
    raspuns = await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS},
                                                  "en": {"linii": [_linie(1, "Bună ziua", "Hello")], "deschis": None}})
    assert raspuns["cerute"] == ["tr"]
    assert (await asyncio.wait_for(lasata, 2)).status_code == 200  # trezită de fraza în engleză
    raspuns = await _trimite(client, sid, gazda, {"tr": {"linii": [], "deschis": DESCHIS}})
    assert raspuns["cerute"] == ["tr"] and raspuns["invitati"][0]["limbi"] == ["tr"]


# ── biletele ────────────────────────────────────────────────────────────────

async def test_biletele_gresite_sunt_refuzate(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_ayse, b_gazda = (await _intra(client, sid, cod))["bilet"], await _bilet_gazda(client, sid)
    app.dependency_overrides.clear()
    assert (await _citeste(client, sid, b_ayse[:-3] + "xyz", "tr")).status_code == 401
    assert (await _citeste(client, "20990101-000000-abcdef", b_ayse, "tr")).status_code == 401
    # biletul invitatului nu poate scrie în fir, iar al gazdei nu e pentru citit
    r = await client.post(f"{T}/fir/{sid}", params={"bilet": b_ayse}, json={"stare": "live", "limbi": {}})
    assert r.status_code == 403
    assert (await _citeste(client, sid, b_gazda, "tr")).status_code == 403
    assert (await _citeste(client, sid, b_ayse, "de")).status_code == 422
    ceas[0] += inv.BILET_S + 1
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 401


async def test_biletele_reinnoite_continua_de_unde_au_ramas(client, depozit_memorie, ceas):
    sid, cod = await _cu_link(client)
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A")], "deschis": None}})
    ayse = await _intra(client, sid, cod, nume="Ayşe")
    await _citeste(client, sid, ayse["bilet"], "tr")  # intră după fraza 1
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(2, "b", "B")], "deschis": None}})
    ceas[0] += inv.BILET_S - 1
    await _citeste(client, sid, ayse["bilet"], "tr")  # pagina citește la fiecare secundă
    ceas[0] += 2
    # ambele bilete au expirat: gazda și invitatul cer altele și continuă
    app.dependency_overrides.clear()
    r = await client.post(f"{T}/fir/{sid}", params={"bilet": b_gazda}, json={"stare": "live", "limbi": {}})
    assert r.status_code == 401
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(3, "c", "C")], "deschis": None}})
    assert (await _citeste(client, sid, ayse["bilet"], "tr")).status_code == 401
    din_nou = await _intra(client, sid, cod, nume="Ayşe", id_=ayse["id"])
    assert din_nou["id"] == ayse["id"]
    assert [x["k"] for x in (await _citeste(client, sid, din_nou["bilet"], "tr")).json()["linii"]] == [2, 3]
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert [i["nume"] for i in raspuns["invitati"]] == ["Ayşe"]  # tot un invitat, nu doi


# ── fluxurile Soniox ale invitaților ───────────────────────────────────────

async def test_cheia_soniox_pentru_limba_unui_invitat(client, depozit_memorie, monkeypatch):
    async def cheie():
        return {"api_key": "temp", "expira": "", "ws_url": "wss://x", "model": "stt-rt-v6"}

    monkeypatch.setattr(soniox, "cheie_temporara", cheie)
    sid = await _sesiune_live(client)
    ca(GAZDA)
    principal = (await client.post(f"{P}/sesiuni/{sid}/soniox")).json()
    assert principal["config"]["translation"]["target_language"] == "ro"
    en = (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"traducere": "en"})).json()
    assert en["config"]["translation"] == {"type": "one_way", "target_language": "en"}
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"traducere": "de"})).status_code == 422


async def test_costul_include_fluxurile_invitatilor(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ca(GAZDA)
    await client.post(f"{P}/sesiuni/{sid}/live", json={
        "timp_ms": 3_600_000, "soniox_s": {"live": 3600, "traducere": 3600, "invitati": 7200}})
    # fluxul principal 0,18 $ + două ore de fluxuri ale invitaților, tot cu traducere: 0,36 $
    assert ses.cost_soniox(ses._sesiuni[sid]) == pytest.approx(0.54)


async def test_in_ciorna_invitatii_asteapta_iar_linkul_ramane_valabil(client, depozit_memorie, ceas):
    """Gazda oprește ședința pentru moment (o pauză lungă): invitații văd că ședința nu transmite, iar
    linkul rămâne bun. Biletul le expiră între timp, așa că pagina lor intră din nou cu linkul; la
    continuare, textul curge iar, cu numerotarea de unde a rămas."""
    sid, cod = await _cu_link(client)
    ayse = await _intra(client, sid, cod, nume="Ayşe")
    await _citeste(client, sid, ayse["bilet"], "tr")
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A")], "deschis": None}})
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 60000})).status_code == 200
    r = (await _citeste(client, sid, ayse["bilet"], "tr")).json()
    assert r["stare"] == "asteptare" and r["pornita"] is False
    raspuns = await _trimite(client, sid, b_gazda, {"tr": {"linii": [], "deschis": None}})
    assert raspuns["cerute"] == [] and raspuns["stare"] == "ciorna"  # laptopul gazdei nu ține fluxuri deschise
    ceas[0] += inv.BILET_S + 1  # o pauză de peste 10 minute
    assert (await _citeste(client, sid, ayse["bilet"], "tr")).status_code == 401
    app.dependency_overrides.clear()
    assert (await client.post(f"{T}/link/{sid}", json={"cod": cod})).status_code == 200
    ayse = await _intra(client, sid, cod, nume="Ayşe", id_=ayse["id"])
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/link")).status_code == 200  # și un link nou se poate da în ciornă
    cod = ses._sesiuni[sid]["link"]["cod"]
    ayse = await _intra(client, sid, cod, nume="Ayşe")
    await _citeste(client, sid, ayse["bilet"], "tr")
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/continua")).status_code == 200
    b_gazda = await _bilet_gazda(client, sid)
    raspuns = await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(2, "b", "B")], "deschis": None}})
    assert raspuns["max_k"] == {"tr": 2}
    r = (await _citeste(client, sid, ayse["bilet"], "tr")).json()
    assert r["stare"] == "live" and [x["k"] for x in r["linii"]] == [2]
