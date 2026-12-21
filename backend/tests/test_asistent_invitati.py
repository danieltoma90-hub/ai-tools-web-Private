# -*- coding: utf-8 -*-
"""Invitații unei ședințe live: văd doar traducerea, fiecare în limba lui.

Gazda îi adaugă după email. Laptopul ei trimite, pe fiecare limbă cerută, frazele traduse; invitații
le citesc cu un bilet semnat, direct de la backend (fără proxy-ul Vercel). Ce alege unul nu schimbă
ce vede altul. Storage, Soniox și Claude sunt simulați; nimic nu pleacă în rețea."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest

import acces
from asistent import depozit, invitati as inv, soniox
from asistent import final as fin
from asistent import sesiune as ses
from auth import verify_token
from main import app

ARE_ACCES_REAL = acces.are_acces
GAZDA = "daniel.toma@totalsoft.ro"
AYSE = "ayse@client.com.tr"
JOHN = "john@client.com"
ION = "ion@totalsoft.ro"
P = "/api/asistent-minuta"
T = "/api/traducere-live"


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


async def _invita(client, sid: str, email: str) -> dict:
    ca(GAZDA)
    r = await client.post(f"{P}/sesiuni/{sid}/invitati", json={"email": email})
    assert r.status_code == 200, r.text
    return r.json()


async def _bilet_invitat(client, sid: str, email: str) -> str:
    ca(email)
    r = await client.post(f"{T}/sedinte/{sid}/bilet")
    assert r.status_code == 200, r.text
    return r.json()["bilet"]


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


async def _citeste(client, sid: str, bilet: str, limba: str, dupa: int = 0):
    app.dependency_overrides.clear()  # invitatul citește direct, doar cu biletul
    return await client.get(f"{T}/fir/{sid}", params={"bilet": bilet, "limba": limba, "dupa": dupa})


# ── modulul și grupul ───────────────────────────────────────────────────────

def test_modulul_traducere_live_e_al_grupului_invitati():
    assert acces.MODULE["traducere-live"] == "Traducere live"
    assert "traducere-live" not in acces.MODULE_DOAR_ADMIN
    cfg = acces.valideaza(acces.config_implicita({AYSE: "invitati", "ana@totalsoft.ro": acces.ERP}))
    grup = next(g for g in cfg["grupuri"] if g["id"] == "invitati")
    assert grup["nume"] == "Invitați" and grup["module"] == ["traducere-live"]
    assert acces.module_permise(AYSE, cfg) == ["traducere-live"]
    assert "traducere-live" in acces.module_permise("ana@totalsoft.ro", cfg)


def test_grupul_invitati_apare_si_in_configuratiile_vechi():
    vechi = {"grupuri": [{"id": acces.ERP, "nume": "Echipa ERP", "module": ["*"]}], "membri": {}}
    cfg = acces.valideaza(vechi)
    assert [g["id"] for g in cfg["grupuri"]] == [acces.ERP, "invitati"]


def test_grupul_invitati_sters_de_administrator_nu_revine():
    cfg = acces.valideaza(acces.config_implicita())
    cfg["grupuri"] = [g for g in cfg["grupuri"] if g["id"] != "invitati"]
    assert all(g["id"] != "invitati" for g in acces.valideaza(cfg)["grupuri"])


def test_contul_din_afara_firmei_fara_grup_vede_doar_traducerea():
    """Conturile din afara @totalsoft.ro nu se fac prin /invite, ci de mână, pentru invitați. Până le pune
    adminul într-un grup nu primesc grupul implicit (Minută, cu documentele colegilor), ci „Invitați”."""
    cfg = acces.valideaza(acces.config_implicita())
    assert acces.grup_al("client@firma.com.tr", cfg)["id"] == acces.INVITATI
    assert acces.module_permise("Client@Firma.com.tr", cfg) == ["traducere-live"]
    # colegii fără grup rămân în grupul implicit, iar un cont extern pus de admin într-un grup rămâne acolo
    assert acces.grup_al("coleg@totalsoft.ro", cfg)["id"] == acces.TOTALSOFT
    cfg["membri"]["client@firma.com.tr"] = acces.ERP
    assert acces.grup_al("client@firma.com.tr", cfg)["id"] == acces.ERP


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
    assert grup == {"client@firma.com.tr": (acces.INVITATI, False), "coleg@totalsoft.ro": (acces.TOTALSOFT, False)}


async def test_invitatul_nu_are_acces_la_asistent(client, depozit_memorie, monkeypatch):
    cfg = acces.valideaza(acces.config_implicita({AYSE: "invitati"}))
    monkeypatch.setattr(acces, "incarca_config", lambda fortat=False, strict=False: cfg)
    monkeypatch.setattr(acces, "are_acces", ARE_ACCES_REAL)
    ca(AYSE)
    assert (await client.get(f"{P}/sesiuni")).status_code == 403
    assert (await client.get(f"{T}/sedinte")).status_code == 200


# ── invitațiile ─────────────────────────────────────────────────────────────

async def test_gazda_invita_si_scoate_invitati(client, depozit_memorie):
    sid = await _sesiune_live(client)
    r = await _invita(client, sid, " Ayse@Client.com.tr ")
    assert [i["email"] for i in r["invitati"]] == [AYSE]
    assert r["invitati"][0]["conectat"] is False and r["link"] == f"/traducere-live?s={sid}"
    r = await _invita(client, sid, AYSE)  # a doua oară: tot o dată
    assert len(r["invitati"]) == 1
    assert ses._sesiuni[sid]["invitati"][0]["email"] == AYSE  # rămâne în ședință, se salvează cu ea
    for gresit in ("nu-e-email", GAZDA):
        assert (await client.post(f"{P}/sesiuni/{sid}/invitati", json={"email": gresit})).status_code == 422
    r = (await client.delete(f"{P}/sesiuni/{sid}/invitati/{AYSE}")).json()
    assert r["invitati"] == []


async def test_doar_gazda_isi_invita_oamenii(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ca(ION)
    assert (await client.post(f"{P}/sesiuni/{sid}/invitati", json={"email": AYSE})).status_code == 404


async def test_invitatul_vede_doar_sedintele_live_la_care_e_invitat(client, depozit_memorie):
    sid = await _sesiune_live(client)
    ca(GAZDA)
    p = (await client.get(f"{P}/parteneri")).json()[0]
    nelive = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Încă nepornită"})).json()["id"]
    await _invita(client, sid, AYSE)
    await _invita(client, nelive, AYSE)
    ca(AYSE)
    sedinte = (await client.get(f"{T}/sedinte")).json()["sedinte"]
    assert [x["sid"] for x in sedinte] == [sid]
    assert sedinte[0]["gazda"] == "Daniel Toma" and "Fluxul de aprobare" in sedinte[0]["titlu"]
    ca(ION)
    assert (await client.get(f"{T}/sedinte")).json()["sedinte"] == []


async def test_biletul_se_da_doar_invitatilor(client, depozit_memorie):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    assert await _bilet_invitat(client, sid, AYSE)
    ca(ION)
    assert (await client.post(f"{T}/sedinte/{sid}/bilet")).status_code == 404


# ── firul fiecărei limbi ────────────────────────────────────────────────────

async def test_fiecare_invitat_vede_doar_limba_lui(client, depozit_memorie, ceas):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    await _invita(client, sid, JOHN)
    b_ayse, b_john = await _bilet_invitat(client, sid, AYSE), await _bilet_invitat(client, sid, JOHN)
    b_gazda = await _bilet_gazda(client, sid)

    r = (await _citeste(client, sid, b_ayse, "tr")).json()
    assert r["linii"] == [] and r["pornita"] is False  # gazda n-a deschis încă fluxul turc
    (await _citeste(client, sid, b_john, "en")).json()
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert sorted(raspuns["cerute"]) == ["en", "tr"]
    assert {i["email"]: i["limba"] for i in raspuns["invitati"]} == {AYSE: "tr", JOHN: "en"}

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
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A"), _linie(2, "b", "B")], "deschis": None}})
    b_ayse = await _bilet_invitat(client, sid, AYSE)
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
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse, b_gazda = await _bilet_invitat(client, sid, AYSE), await _bilet_gazda(client, sid)
    await _citeste(client, sid, b_ayse, "tr")
    assert (await _trimite(client, sid, b_gazda, {}))["cerute"] == ["tr"]
    ceas[0] += inv.PREZENT_S + 1
    raspuns = await _trimite(client, sid, b_gazda, {})
    assert raspuns["cerute"] == [] and raspuns["invitati"][0]["conectat"] is False


async def test_pauza_si_gazda_tacuta(client, depozit_memorie, ceas):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse, b_gazda = await _bilet_invitat(client, sid, AYSE), await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {}, stare="pauza")
    assert (await _citeste(client, sid, b_ayse, "tr")).json()["stare"] == "pauza"
    ceas[0] += inv.GAZDA_TACUTA_S + 1
    assert (await _citeste(client, sid, b_ayse, "tr")).json()["gazda_activa"] is False


# ── biletele ────────────────────────────────────────────────────────────────

async def test_biletele_gresite_sunt_refuzate(client, depozit_memorie, ceas):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse, b_gazda = await _bilet_invitat(client, sid, AYSE), await _bilet_gazda(client, sid)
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


async def test_contul_scos_din_grup_pierde_traducerea_in_zece_minute(client, depozit_memorie, ceas, monkeypatch):
    """Firul nu întreabă de cont la fiecare citire: biletul ține 10 minute, apoi pagina cere altul pe
    ruta autentificată, care verifică din nou contul (dezactivat?), grupul și invitația."""
    cfg = {"x": acces.valideaza(acces.config_implicita({AYSE: acces.INVITATI}))}
    monkeypatch.setattr(acces, "incarca_config", lambda fortat=False, strict=False: cfg["x"])
    monkeypatch.setattr(acces, "are_acces", ARE_ACCES_REAL)
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    # adminul o mută pe Ayse într-un grup fără „Traducere live”
    cfg["x"] = acces.valideaza(acces.config_implicita({AYSE: acces.TOTALSOFT}))
    ceas[0] += 9 * 60
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 200
    ceas[0] += 2 * 60
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 401
    ca(AYSE)
    assert (await client.post(f"{T}/sedinte/{sid}/bilet")).status_code == 403


async def test_biletele_reinnoite_continua_de_unde_au_ramas(client, depozit_memorie, ceas):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A")], "deschis": None}})
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    await _citeste(client, sid, b_ayse, "tr")  # intră după fraza 1
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(2, "b", "B")], "deschis": None}})
    ceas[0] += inv.BILET_S + 1
    # ambele bilete au expirat: gazda și invitatul cer altele și continuă
    app.dependency_overrides.clear()
    r = await client.post(f"{T}/fir/{sid}", params={"bilet": b_gazda}, json={"stare": "live", "limbi": {}})
    assert r.status_code == 401
    b_gazda = await _bilet_gazda(client, sid)
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(3, "c", "C")], "deschis": None}})
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 401
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    assert [x["k"] for x in (await _citeste(client, sid, b_ayse, "tr")).json()["linii"]] == [2, 3]


async def test_invitatul_scos_nu_mai_vede_nimic(client, depozit_memorie, ceas):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    ca(GAZDA)
    await client.delete(f"{P}/sesiuni/{sid}/invitati/{AYSE}")
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 403


async def test_dupa_incheiere_invitatii_nu_mai_vad_nimic(client, depozit_memorie, ceas, monkeypatch):
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse, b_gazda = await _bilet_invitat(client, sid, AYSE), await _bilet_gazda(client, sid)
    await _citeste(client, sid, b_ayse, "tr")
    await _trimite(client, sid, b_gazda, {"tr": {"linii": [_linie(1, "a", "A")], "deschis": None}})

    async def finalizeaza(s, la_pas):
        return {}

    monkeypatch.setattr(fin, "finalizeaza", finalizeaza)
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/incheie")).status_code == 200
    r = (await _citeste(client, sid, b_ayse, "tr", 0)).json()
    assert r["stare"] == "incheiata" and r["linii"] == [] and r["deschis"] is None
    ca(AYSE)
    assert (await client.get(f"{T}/sedinte")).json()["sedinte"] == []


async def test_biletul_expirat_dupa_incheiere_duce_la_sedinta_incheiata(client, depozit_memorie, ceas, monkeypatch):
    """Biletul poate expira chiar după încheiere: cel nou trebuie să arate „s-a încheiat”, nu „nu e live”."""
    sid = await _sesiune_live(client)
    await _invita(client, sid, AYSE)
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    await _citeste(client, sid, b_ayse, "tr")

    async def finalizeaza(s, la_pas):
        return {}

    monkeypatch.setattr(fin, "finalizeaza", finalizeaza)
    ca(GAZDA)
    assert (await client.post(f"{P}/sesiuni/{sid}/incheie")).status_code == 200
    ceas[0] += inv.BILET_S + 1
    assert (await _citeste(client, sid, b_ayse, "tr")).status_code == 401
    b_ayse = await _bilet_invitat(client, sid, AYSE)
    r = (await _citeste(client, sid, b_ayse, "tr", 0)).json()
    assert r["stare"] == "incheiata" and r["linii"] == []
    # cine nu e invitat tot nu primește bilet
    ca(ION)
    assert (await client.post(f"{T}/sedinte/{sid}/bilet")).status_code == 404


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
