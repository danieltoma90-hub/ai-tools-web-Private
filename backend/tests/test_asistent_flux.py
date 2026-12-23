# -*- coding: utf-8 -*-
"""Drumul complet al Asistentului de minută, prin rute: partener → ședință → live → încheiere →
minută → ștergere. Storage, Soniox și Claude sunt simulați; niciun apel nu pleacă în rețea."""
import json
from pathlib import Path

import pytest

import claude
import jobs
from asistent import ai, depozit, soniox
from asistent import final as fin
from asistent import minuta as gen_minuta
from asistent import sesiune as ses
from auth import verify_token
from main import app

EMAIL = "daniel.toma@totalsoft.ro"
P = "/api/asistent-minuta"


@pytest.fixture
def depozit_memorie(monkeypatch):
    store: dict[str, bytes] = {}

    def listeaza(dosar):
        pref = dosar.rstrip("/") + "/"
        nume = {k[len(pref):].split("/")[0] for k in store if k.startswith(pref)}
        return [{"name": n, "id": "x" if (pref + n) in store else None,
                 "metadata": {"size": len(store[pref + n])} if (pref + n) in store else None} for n in sorted(nume)]

    monkeypatch.setattr(depozit, "citeste_bytes", lambda cale: store.get(cale))
    monkeypatch.setattr(depozit, "scrie_bytes", lambda cale, date, ct="": store.__setitem__(cale, bytes(date)))
    monkeypatch.setattr(depozit, "listeaza", listeaza)
    monkeypatch.setattr(depozit, "sterge", lambda cai: [store.pop(c, None) for c in cai])
    monkeypatch.setattr(depozit, "url_incarcare", lambda cale: {"cale": cale, "signed_url": f"https://up/{cale}", "token": "t"})
    monkeypatch.setattr(depozit, "url_descarcare", lambda cale, expira_s=3600: f"https://dl/{cale}")
    monkeypatch.setattr(ses, "_sesiuni", {})
    monkeypatch.setattr(ses, "_segmente", {})
    monkeypatch.setattr(ses, "_rt", {})
    monkeypatch.setattr(ses, "SALVARE_LA_S", 0)
    return store


@pytest.fixture
def claude_simulat(monkeypatch):
    cereri = []

    async def raspunde(intrebare, **kw):
        cereri.append({"intrebare": intrebare, **kw})
        schema = kw.get("schema")
        if schema is ai.SCHEMA_SCANARE:
            text = json.dumps({
                "carduri": [{"tip": "legatura_azi", "titlu": "Aprobarea revine la buget",
                             "text": "La 00:00:05 s-a spus că bugetul e aprobat de director.",
                             "trimiteri": [{"tip": "ora", "eticheta": "bugetul", "ora": "00:00:05"}],
                             "intrebare": "Who approves above the budget?", "minuta_tip": "", "incredere": 0.8},
                            {"tip": "clarificare", "titlu": "Slab", "text": "x", "trimiteri": [],
                             "intrebare": "", "minuta_tip": "", "incredere": 0.3}],
                "prezentari": [{"cod": "V2", "nume": "Ahmet Yılmaz", "ora": "00:00:10",
                                "citat": "Ben Ahmet Yılmaz, satın alma müdürüyüm."}],
                "subiect": {"tip": "niciunul", "subiect_id": "", "titlu": "", "motiv": ""},
                "intrebari_manual": [],
            })
        elif schema is ai.SCHEMA_SENS:
            text = json.dumps({"locuri": [{"ora": "00:00:20", "auzit": "kapax", "propunere": "CAPEX",
                                           "motiv": "termen financiar"}]})
        else:
            text = "Bugetul a fost aprobat [00:00:05]."
        return claude.Raspuns(text, "end_turn")

    monkeypatch.setattr(claude, "raspunde", raspunde)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    return cereri


@pytest.fixture
def utilizator():
    app.dependency_overrides[verify_token] = lambda: {"id": "u1", "email": EMAIL}
    yield
    app.dependency_overrides.clear()


def _seg(n, v, start, text):
    return {"n": n, "v": v, "start": start, "end": start + 4000, "limba": "tr", "text": text, "sursa": "online"}


LUNG = " ".join(["satın alma onayı bütçe limiti depo transfer"] * 30)


async def _sesiune_live(client):
    p = (await client.post(f"{P}/parteneri", json={"nume": "Örnek Gıda", "tara": "TR"})).json()
    assert p["id"] == "ornek-gida"
    s = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"], "subiect": "Fluxul de aprobare"})).json()
    sid = s["id"]
    r = await client.patch(f"{P}/sesiuni/{sid}", json={"agenda": ["Fluxul de aprobare", "Depozite"],
                                                      "setari": {"limba_start": "tr", "traducere": "ro"}})
    assert [t["titlu"] for t in r.json()["agenda"]] == ["Fluxul de aprobare", "Depozite"]
    refuz = await client.post(f"{P}/sesiuni/{sid}/porneste", json={"sursa": "live", "acord": False})
    assert refuz.status_code == 422  # fără gestul de acord, înregistrarea nu pornește
    s = (await client.post(f"{P}/sesiuni/{sid}/porneste", json={"sursa": "live", "acord": True})).json()
    assert s["stare"] == "live" and s["acord"]["ora"]
    assert s["agenda"][0]["stare"] == "curent"
    return sid


async def test_drumul_live_scanare_si_resincronizare(client, utilizator, depozit_memorie, claude_simulat):
    sid = await _sesiune_live(client)
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(1, "V1", 1000, "Bugün onay akışını konuşacağız."),
                     _seg(2, "V2", 6000, "Ben Ahmet Yılmaz, satın alma müdürüyüm.")],
        "evenimente": [], "ver": 0, "timp_ms": 10000})).json()
    assert r["ack"] == 2 and r["carduri"] == []

    # o frază lipsă (n=4 fără 3) oprește lotul: serverul cere de la 3
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(4, "V1", 20000, "x")], "ver": r["ver"], "timp_ms": 25000})).json()
    assert r["ack"] == 2

    # destule cuvinte și 90 s → scanarea pornește în fundal
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(2, "V2", 6000, "dublură"), _seg(3, "V1", 20000, LUNG), _seg(4, "V2", 95000, "evet")],
        "ver": r["ver"], "timp_ms": 100000})).json()
    assert r["ack"] == 4
    s = ses._sesiuni[sid]
    await ses.runtime(s)["scan"]
    carduri, vorbitori = list(r["carduri"]), r["vorbitori"]
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={"ver": r["ver"], "timp_ms": 101000})).json()
    carduri += r["carduri"]
    vorbitori = r["vorbitori"] or vorbitori
    titluri = [c["titlu"] for c in carduri]
    assert "Aprobarea revine la buget" in titluri and "Slab" not in titluri  # pragul de încredere
    assert any(c["tip"] == "cine_vorbeste" for c in carduri)
    v2 = next(v for v in vorbitori if v["cod"] == "V2")
    assert v2["sugestie"]["nume"] == "Ahmet Yılmaz" and v2["nume"] == ""  # propunere, nu nume ghicit
    # cererea pleacă cu contextul și transcrierea în blocuri cu cache, pe modelul ales
    cerere = claude_simulat[0]
    assert cerere["model_ales"] == "claude-opus-5-5" and cerere["efort"] == "low"
    assert cerere["blocuri"][0]["cache_control"] == {"type": "ephemeral"}
    assert "V1 (tr): Bugün onay" in cerere["blocuri"][-1]["text"]

    # evenimente: nume confirmat, trecere de subiect, moment marcat
    agenda = s["agenda"]
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={"ver": r["ver"], "timp_ms": 102000, "evenimente": [
        {"id": "e1", "tip": "nume", "cod": "V2", "nume": "Ahmet Yılmaz", "cum": "s-a prezentat la 00:00:10"},
        {"id": "e2", "tip": "subiect", "subiect": agenda[1]["id"], "ms": 101000},
        {"id": "e3", "tip": "moment", "ms": 101500, "nota": "cifra de buget"},
        {"id": "e3", "tip": "moment", "ms": 101500, "nota": "cifra de buget"},  # același id: o dată
    ]})).json()
    assert [t["stare"] for t in r["agenda"]] == ["discutat", "curent"]
    assert len(s["momente"]) == 1
    assert ses.nume_coduri(s) == {"V2": "Ahmet Yılmaz"}

    # serverul „repornește”: ședința se reîncarcă din Storage, iar pagina continuă de la ack
    await ses.salveaza(s, fortat=True)
    ses._sesiuni.clear(), ses._segmente.clear(), ses._rt.clear()
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(5, "V1", 110000, "devam")], "ver": 0, "timp_ms": 115000})).json()
    assert r["ack"] == 5


async def test_scanare_eroare_nu_opreste_sedinta(client, utilizator, depozit_memorie, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")

    async def pica(*a, **k):
        raise RuntimeError("credit epuizat")

    monkeypatch.setattr(claude, "raspunde", pica)
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(1, "V1", 1000, LUNG)], "ver": 0, "timp_ms": 95000})
    await ses.runtime(ses._sesiuni[sid])["scan"]
    r = await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(2, "V1", 96000, "devam")], "ver": 0, "timp_ms": 97000})
    assert r.status_code == 200 and r.json()["ack"] == 2
    assert "credit epuizat" in r.json()["scanare"]["eroare"]


async def test_limita_de_cost_opreste_scanarea(client, utilizator, depozit_memorie, claude_simulat):
    sid = await _sesiune_live(client)
    s = ses._sesiuni[sid]
    s["setari"]["limita_usd"] = 1.0
    s["cost"]["claude_usd"] = 1.5
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [_seg(1, "V1", 1000, LUNG)], "timp_ms": 95000})
    assert ses.runtime(s).get("scan") is None
    assert claude_simulat == []


async def test_incheierea_transcrierea_finala_si_minuta(client, utilizator, depozit_memorie, claude_simulat, monkeypatch):
    monkeypatch.setenv("SONIOX_API_KEY", "k")
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [
        _seg(1, "V1", 0, "Bugün onay akışını konuşacağız."), _seg(2, "V2", 5000, "Bütçe onaylandı.")],
        "timp_ms": 9000, "evenimente": [{"id": "n1", "tip": "nume", "cod": "V1", "nume": "Daniel Toma", "cum": "tu"}]})
    semnat = (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", json={"r": 1, "parte": 0, "bytes": 3})).json()
    depozit_memorie[semnat["cale"]] = b"abc"

    async def transcrie(url, config, ref="", la_pas=None):
        assert url.endswith("/audio/r1.webm")
        return ([{"text": "Bugün", "start_ms": 100, "end_ms": 600, "speaker": "1", "language": "tr", "confidence": 0.9},
                 {"text": " onay", "start_ms": 600, "end_ms": 900, "speaker": "1", "language": "tr", "confidence": 0.3},
                 {"text": "Bütçe", "start_ms": 5100, "end_ms": 5600, "speaker": "2", "language": "tr", "confidence": 0.9}],
                9000)

    monkeypatch.setattr(soniox, "transcrie_complet", transcrie)
    r = (await client.post(f"{P}/sesiuni/{sid}/incheie")).json()
    j = jobs.get_job(r["job_id"])
    assert j["status"] == "done", j
    final = j["final"]
    assert final["sursa"] == "soniox"
    assert [x["v"] for x in final["segmente"]] == ["V1", "V2"]  # etichetele finale legate de coduri
    assert any(x["tip"] == "motor" for x in final["de_verificat"])
    assert any(x["tip"] == "sens" and "CAPEX" in x["text"] for x in final["de_verificat"])
    s = ses._sesiuni[sid]
    assert s["stare"] == "finala" and s["cost"]["soniox_asincron_s"] == 9.0
    assert f"{depozit.cale_sesiune(EMAIL, sid)}/audio/r1.webm" in depozit_memorie  # bucățile reunite

    async def genereaza(s_, text, **kw):
        assert "[00:00:00] Daniel Toma: Bugün onay" in text
        cale = Path(depozit_memorie and __import__("tempfile").mktemp(suffix=".docx"))
        cale.write_bytes(b"docx")
        return cale, "<html></html>"

    monkeypatch.setattr(gen_minuta, "genereaza", genereaza)
    monkeypatch.setattr(jobs, "livreaza", lambda job_id, cale, tool, filename: (f"{tool}/x/{filename}", "ZG9jeA=="))
    r = (await client.post(f"{P}/sesiuni/{sid}/minuta", json={"limba": "ro"})).json()
    j = jobs.get_job(r["job_id"])
    assert j["status"] == "done", j
    assert j["filename"].startswith("Minuta_Asistent_rnek_G") or j["filename"].startswith("Minuta_Asistent_")
    assert len(ses._sesiuni[sid]["minute"]) == 1

    monkeypatch.setattr("storage.delete_file", lambda cale: None)
    r = await client.delete(f"{P}/sesiuni/{sid}")
    assert r.json()["sters"] is True
    assert not [k for k in depozit_memorie if f"/s/{sid}/" in k]


VTT = """WEBVTT

00:00:01.000 --> 00:00:04.000
<v Dirim>Bugün onay akışını konuşacağız.</v>

00:00:04.500 --> 00:00:07.000
<v Daniel Toma>Let us start with the approval flow.</v>
"""


async def test_inregistrare_vtt_redata_si_incheiata(client, utilizator, depozit_memorie, claude_simulat):
    p = (await client.post(f"{P}/parteneri", json={"nume": "VEDAŞ"})).json()
    sid = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"]})).json()["id"]
    semnat = (await client.post(f"{P}/sesiuni/{sid}/inregistrare/semnat",
                                json={"filename": "teams.vtt", "tip": "vtt"})).json()
    depozit_memorie[semnat["cale"]] = VTT.encode()
    r = (await client.post(f"{P}/sesiuni/{sid}/inregistrare", json={"tip": "vtt"})).json()
    j = jobs.get_job(r["job_id"])
    assert j["status"] == "done", j
    s = j["sesiune"]
    assert s["stare"] == "transcrisa" and s["sursa"] == "vtt"
    assert {v["cod"]: v["nume"] for v in s["vorbitori_lista"]} == {"V1": "Dirim", "V2": "Daniel Toma"}
    r = (await client.post(f"{P}/sesiuni/{sid}/incheie")).json()
    j = jobs.get_job(r["job_id"])
    assert j["status"] == "done", j
    assert j["final"]["sursa"] == "vtt" and len(j["final"]["segmente"]) == 2


async def test_inregistrare_prea_mare_refuzata(client, utilizator, depozit_memorie):
    p = (await client.post(f"{P}/parteneri", json={"nume": "X"})).json()
    sid = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"]})).json()["id"]
    r = await client.post(f"{P}/sesiuni/{sid}/inregistrare/semnat",
                          json={"filename": "a.webm", "bytes": 60_000_000, "tip": "audio"})
    assert r.status_code == 413


async def test_alta_persoana_nu_vede_sedinta(client, depozit_memorie):
    app.dependency_overrides[verify_token] = lambda: {"id": "u1", "email": EMAIL}
    p = (await client.post(f"{P}/parteneri", json={"nume": "Y"})).json()
    sid = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"]})).json()["id"]
    app.dependency_overrides[verify_token] = lambda: {"id": "u2", "email": "alt@totalsoft.ro"}
    try:
        assert (await client.get(f"{P}/sesiuni/{sid}")).status_code == 404
    finally:
        app.dependency_overrides.clear()


async def test_corectura_se_noteaza_pe_limba(client, utilizator, depozit_memorie, claude_simulat):
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [_seg(1, "V1", 0, "kapax bütçesi onaylandı")],
                                                       "timp_ms": 5000})
    j = jobs.get_job((await client.post(f"{P}/sesiuni/{sid}/incheie")).json()["job_id"])
    assert j["status"] == "done", j
    r = (await client.patch(f"{P}/sesiuni/{sid}/final", json={
        "corectura": {"n": 1, "inainte": "kapax", "dupa": "CAPEX"}})).json()
    assert r["final_date"]["segmente"][0]["text"].startswith("CAPEX bütçesi")
    assert r["rata_corecturi"]["tr"]["corectate"] == 1


async def test_sedinta_lunga_pe_mai_multe_rulari(client, utilizator, depozit_memorie, claude_simulat, monkeypatch):
    """O ședință de 6 ore se înregistrează în rulări de 2 ore: fiecare se transcrie separat, iar
    orele frazelor finale rămân orele din ședință (rularea 2 pornește la 02:00:00)."""
    monkeypatch.setenv("SONIOX_API_KEY", "k")
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [
        _seg(1, "V1", 1000, "Bugün onay akışını konuşacağız."), _seg(2, "V1", 7_200_500, "İkinci bölüm başlıyor.")],
        "timp_ms": 7_210_000})
    for r, start in ((1, 0), (2, 7_200_000)):
        semnat = (await client.post(f"{P}/sesiuni/{sid}/audio/semnat",
                                    json={"r": r, "parte": 0, "bytes": 3, "start_ms": start})).json()
        depozit_memorie[semnat["cale"]] = b"abc"
    apeluri = []

    async def transcrie(url, config, ref="", la_pas=None):
        apeluri.append(url)
        return ([{"text": "Merhaba", "start_ms": 500, "end_ms": 900, "speaker": "1", "language": "tr", "confidence": 0.9}], 3_600_000)

    monkeypatch.setattr(soniox, "transcrie_complet", transcrie)
    j = jobs.get_job((await client.post(f"{P}/sesiuni/{sid}/incheie")).json()["job_id"])
    assert j["status"] == "done", j
    assert [u.rsplit("/", 1)[-1] for u in apeluri] == ["r1.webm", "r2.webm"]
    assert [x["start"] for x in j["final"]["segmente"]] == [500, 7_200_500]
    assert ses._sesiuni[sid]["cost"]["soniox_asincron_s"] == 7200.0


# ── ciorna: ședința oprită pentru moment, reluată mai târziu, apoi finalizată ──

async def test_ciorna_opreste_sedinta_si_o_continua(client, utilizator, depozit_memorie, claude_simulat, monkeypatch):
    """La o pauză lungă, gazda oprește ședința pentru moment: nu mai curge sunet, nu se mai deschid
    fluxuri Soniox și nu se mai urcă înregistrare, dar ce s-a spus rămâne. Ședința rămâne la pasul
    „În ședință” (ciornă) și continuă de unde a rămas."""
    monkeypatch.setenv("SONIOX_API_KEY", "k")
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [
        _seg(1, "V1", 1000, "Bugün onay akışını konuşacağız."), _seg(2, "V2", 6000, "Bütçe onaylandı.")],
        "timp_ms": 11000})
    r = await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 12000})
    assert r.status_code == 200, r.text
    assert r.json()["stare"] == "ciorna" and r.json()["durata_ms"] == 12000
    assert "segmente" not in r.json()  # răspunsul e scurt: frazele le are deja pagina
    s = ses._sesiuni[sid]
    salvata = json.loads(depozit_memorie[f"{depozit.cale_sesiune(EMAIL, sid)}/sesiune.json"])
    assert salvata["stare"] == "ciorna"  # scrisă pe loc: pagina se poate închide
    assert next(x for x in ses.index(EMAIL) if x["id"] == sid)["stare"] == "ciorna"
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 12000})).status_code == 200  # a doua oară: nimic nou
    assert [e["text"] for e in s["evenimente"] if "Oprire" in e["text"]] == ["— Oprire pentru moment la 00:00:12 —"]

    # în ciornă nu se transcrie și nu se înregistrează nimic
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox")).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", json={"r": 2, "parte": 0, "bytes": 3})).status_code == 409
    # dar ce face gazda între timp (nume, „Pentru minută”) se păstrează
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={"timp_ms": 12000, "evenimente": [
        {"id": "c1", "tip": "nume", "cod": "V2", "nume": "Ahmet Yılmaz", "cum": "s-a prezentat"}]})).json()
    assert r["stare"] == "ciorna" and ses.nume_coduri(s) == {"V2": "Ahmet Yılmaz"}

    r = await client.post(f"{P}/sesiuni/{sid}/continua")
    assert r.status_code == 200, r.text
    assert r.json()["stare"] == "live" and r.json()["durata_ms"] == 12000
    assert next(x for x in ses.index(EMAIL) if x["id"] == sid)["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/continua")).status_code == 200  # a doua oară: nimic nou
    assert [e["text"] for e in s["evenimente"] if "Continuare" in e["text"]] == ["— Continuare după oprire, de la 00:00:12 —"]
    # ședința curge din nou: frazele noi se adaugă după cele vechi
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(3, "V1", 13000, "Devam ediyoruz.")], "timp_ms": 17000})).json()
    assert r["ack"] == 3 and r["stare"] == "live"


async def test_ciorna_cu_ultimul_lot_la_inchiderea_paginii(client, utilizator, depozit_memorie, claude_simulat):
    """Pagina închisă în timpul ședinței (fila, reîncărcarea): o singură cerere, care pleacă și după
    ce pagina s-a închis, duce ultimele fraze, schimbările și secundele Soniox și trece ședința în
    ciornă. Frazele deja primite nu se dublează, iar marcajul opririi vine după ultima frază."""
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [_seg(1, "V1", 1000, "Merhaba.")], "timp_ms": 5000})
    r = await client.post(f"{P}/sesiuni/{sid}/ciorna", json={
        "timp_ms": 11000,
        "segmente": [_seg(1, "V1", 1000, "Merhaba."), _seg(2, "V2", 6000, "Bütçe onaylandı.")],
        "evenimente": [{"id": "p1", "tip": "nume", "cod": "V2", "nume": "Ahmet Yılmaz", "cum": "s-a prezentat"}],
        "soniox_s": {"live": 9.5, "traducere": 9.5, "invitati": 0}})
    assert r.status_code == 200, r.text
    assert r.json()["stare"] == "ciorna" and r.json()["durata_ms"] == 11000
    s = ses._sesiuni[sid]
    assert [x["n"] for x in ses.segmente(s)] == [1, 2]
    assert ses.nume_coduri(s) == {"V2": "Ahmet Yılmaz"}
    assert s["cost"]["soniox_live_s"] == 9.5
    oprire = next(e for e in s["evenimente"] if "Oprire" in e["text"])
    assert oprire["dupa_n"] == 2  # după ultima frază, nu înaintea ei
    salvata = json.loads(depozit_memorie[f"{depozit.cale_sesiune(EMAIL, sid)}/sesiune.json"])
    assert salvata["stare"] == "ciorna"


async def test_ciorna_doar_dintr_o_sedinta_live(client, utilizator, depozit_memorie):
    p = (await client.post(f"{P}/parteneri", json={"nume": "Z"})).json()
    sid = (await client.post(f"{P}/sesiuni", json={"partener_id": p["id"]})).json()["id"]
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 0})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/continua")).status_code == 409
    ses._sesiuni[sid]["stare"] = "finala"
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 0})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/continua")).status_code == 409


async def test_ciorna_ramane_dupa_repornirea_serverului(client, utilizator, depozit_memorie, claude_simulat):
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [_seg(1, "V1", 1000, "Merhaba.")], "timp_ms": 5000})
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 6000})).status_code == 200
    ses._sesiuni.clear(), ses._segmente.clear(), ses._rt.clear()
    s = (await client.get(f"{P}/sesiuni/{sid}")).json()
    assert s["stare"] == "ciorna" and s["durata_ms"] == 6000 and len(s["segmente"]) == 1
    assert (await client.post(f"{P}/sesiuni/{sid}/continua")).json()["stare"] == "live"


async def test_ciorna_se_finalizeaza(client, utilizator, depozit_memorie, claude_simulat, monkeypatch):
    """„Finalizează ședința” merge și din ciornă: trece la „După ședință”, cu consumul live notat."""
    import consum
    notate = []
    monkeypatch.setattr(consum, "inregistreaza", lambda *a, **k: notate.append(a))

    async def finalizeaza(s, la_pas):
        s["stare"] = "finala"
        return {"segmente": []}

    monkeypatch.setattr(fin, "finalizeaza", finalizeaza)
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/live", json={"segmente": [_seg(1, "V1", 1000, "Merhaba.")], "timp_ms": 5000})
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", json={"timp_ms": 6000})).status_code == 200
    r = await client.post(f"{P}/sesiuni/{sid}/incheie")
    assert r.status_code == 200, r.text
    assert jobs.get_job(r.json()["job_id"])["status"] == "done"
    assert ses._sesiuni[sid]["stare"] == "finala"
    # consumul Claude din ședință se notează o dată (al jobului de încheiere se notează separat)
    assert len([c for c in notate if c[2].eforturi == {"low", "medium"}]) == 1


# ── un singur înregistrator: o a doua filă (sau alt laptop) pe aceeași ședință doar citește ──

@pytest.fixture
def cheie_soniox(monkeypatch):
    async def cheie():
        return {"api_key": "temp", "expira": "", "ws_url": "wss://x", "model": "stt-rt-v6"}

    monkeypatch.setattr(soniox, "cheie_temporara", cheie)


async def test_a_doua_fila_nu_inregistreaza(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Fila A înregistrează. Fila B, deschisă pe aceeași ședință, nu primește cheie Soniox și nu urcă
    înregistrare; frazele ei nu intră (le are A), dar ce schimbă gazda din ea (numele) intră."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={**A, "traducere": "en"})).status_code == 200
    r = await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)
    assert r.status_code == 409 and "altă filă" in r.json()["detail"]
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=B, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 200

    rb = (await client.post(f"{P}/sesiuni/{sid}/live", params=B, json={
        "inregistrez": True, "segmente": [_seg(1, "V1", 1000, "Kopya.")], "timp_ms": 90000,
        "soniox_s": {"live": 500, "traducere": 500}})).json()
    assert rb["motor_altul"] is True and rb["ack"] == 0
    s = ses._sesiuni[sid]
    assert ses.segmente(s) == [] and s["cost"]["soniox_live_s"] == 0 and s.get("durata_ms", 0) == 0
    ra = (await client.post(f"{P}/sesiuni/{sid}/live", params=A, json={
        "inregistrez": True, "segmente": [_seg(1, "V1", 1000, "Merhaba.")], "timp_ms": 5000})).json()
    assert ra["motor_altul"] is False and ra["ack"] == 1
    rb = (await client.post(f"{P}/sesiuni/{sid}/live", params=B, json={"evenimente": [
        {"id": "b1", "tip": "nume", "cod": "V1", "nume": "Ahmet Yılmaz", "cum": "s-a prezentat"}]})).json()
    assert rb["motor_altul"] is True and ses.nume_coduri(s) == {"V1": "Ahmet Yılmaz"}

    assert (await client.get(f"{P}/sesiuni/{sid}", params=B)).json()["motor_altul"] is True
    assert (await client.get(f"{P}/sesiuni/{sid}", params=A)).json()["motor_altul"] is False
    # B nu poate opri și nici finaliza ședința pe care o înregistrează A
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=B, json={"timp_ms": 6000})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/incheie", params=B)).status_code == 409
    assert s["stare"] == "live"


async def test_preluarea_inregistrarii(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """„Preia înregistrarea aici”: B cere locul, dar nu înregistrează peste A. A află la următoarea
    sincronizare, își oprește sunetul, își urcă înregistrarea și își trimite ultimele fraze (care intră),
    apoi predă locul; ședința rămâne în curs, iar B o continuă."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    rb = (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()
    assert rb["predat"] is False and rb["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)).status_code == 409
    ra = (await client.post(f"{P}/sesiuni/{sid}/live", params=A, json={
        "inregistrez": True, "segmente": [_seg(1, "V1", 1000, "Eski.")], "timp_ms": 5000})).json()
    assert ra["predare"] is True and ra["motor_altul"] is False and ra["ack"] == 1
    # cererea lui B o vede doar fila care înregistrează
    rb = (await client.post(f"{P}/sesiuni/{sid}/live", params=B, json={})).json()
    assert rb["predare"] is False
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 200
    # o filă care nu ține locul nu îl poate preda
    assert (await client.post(f"{P}/sesiuni/{sid}/predare", params=B, json={"timp_ms": 7000})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/predare", params=A, json={"timp_ms": 7000})).json()["stare"] == "live"
    rb = (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()
    assert rb["predat"] is True and rb["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)).status_code == 409
    ra = (await client.post(f"{P}/sesiuni/{sid}/live", params=A, json={"inregistrez": True, "timp_ms": 9000})).json()
    assert ra["motor_altul"] is True and ra["predare"] is False
    s = ses._sesiuni[sid]
    assert [x["text"] for x in ses.segmente(s)] == ["Eski."] and s["durata_ms"] == 7000
    assert [x["r"] for x in s["audio"]["rulari"]] == [1]


async def test_predarea_fara_cerere_lasa_locul_liber(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Cererea a expirat cât A preda (fila care a cerut s-a închis): locul rămâne liber, iar ședința în
    curs; o filă îl ia la pornire. Din fila care a cerut, oprirea pentru moment a lui A o continuă."""
    sid = await _sesiune_live(client)
    A, B, C = {"motor": "A"}, {"motor": "B"}, {"motor": "C"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    await client.post(f"{P}/sesiuni/{sid}/motor", params=B)
    ses.runtime(ses._sesiuni[sid])["preluare"]["pana"] = 0
    assert (await client.post(f"{P}/sesiuni/{sid}/live", params=A, json={"inregistrez": True})).json()["predare"] is False
    assert (await client.post(f"{P}/sesiuni/{sid}/predare", params=A, json={"timp_ms": 7000})).json()["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=C)).status_code == 200
    # A s-a oprit singur pentru moment, iar B o continuă de unde a rămas
    await client.post(f"{P}/sesiuni/{sid}/ciorna", params=C, json={"timp_ms": 8000})
    assert (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()["stare"] == "ciorna"


async def test_preluarea_fara_inregistrator_e_pe_loc(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Dacă nicio filă nu mai ține locul (cea care înregistra a dispărut fără ciornă), B îl primește pe
    loc; fila veche, dacă revine, nu mai poate înregistra."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    ses.runtime(ses._sesiuni[sid])["motor"]["pana"] = 0  # locul lui A a expirat
    rb = (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()
    assert rb["predat"] is True and rb["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/motor")).status_code == 422


async def test_bucatile_unei_rulari_raman_ale_filei_ei(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Două file care aleg același număr de rulare (fila veche își urcă ultima bucată după ce noua a
    început) nu își acoperă una alteia bucățile: rularea rămâne a filei care a început-o."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 200
    ses.runtime(ses._sesiuni[sid])["motor"]["pana"] = 0
    assert (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()["predat"] is True
    r = await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=B, json={"r": 1, "parte": 0, "bytes": 5})
    assert r.status_code == 409 and "altă filă" in r.json()["detail"]
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=B, json={"r": 2, "parte": 0, "bytes": 5})).status_code == 200
    # ultima bucată a lui A, venită după preluare, intră în rularea lui
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": 1, "bytes": 4})).status_code == 200
    rulari = {x["r"]: x for x in ses._sesiuni[sid]["audio"]["rulari"]}
    assert (rulari[1]["parti"], rulari[1]["bytes"], rulari[2]["bytes"]) == (2, 7, 5)
    # o pagină veche, fără id de filă, urcă mai departe ca înainte
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", json={"r": 2, "parte": 1, "bytes": 1})).status_code == 200


# ── bucățile rămase pe disc: o pagină închisă sau oprită brusc își lasă în browser bucățile neurcate,
#    iar pagina următoare le urcă, cu id-ul filei care le-a înregistrat (`fila`) ──

async def test_bucatile_ramase_urca_si_din_ciorna(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Fila A a înregistrat rularea 1 și s-a închis cu bucata 1 neurcată, iar ciorna a ajuns la server.
    Pagina următoare (fila C) urcă bucata rămasă în rularea lui A, deși ședința e în ciornă, iar o
    rulare a lui A pe care serverul n-a văzut-o încă se face acum. Fără `fila`, ciorna refuză ca înainte."""
    sid = await _sesiune_live(client)
    A, C = {"motor": "A"}, {"motor": "C"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=A, json={"timp_ms": 60000})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 1, "parte": 1, "bytes": 4})).status_code == 409
    r = await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 1, "parte": 1, "bytes": 4, "fila": "A"})
    assert r.status_code == 200 and r.json()["cale"].endswith("/audio/r1-00001.webm")
    r = await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 2, "parte": 0, "bytes": 5, "start_ms": 45000, "fila": "A"})
    assert r.status_code == 200
    s = ses._sesiuni[sid]
    rulari = {x["r"]: x for x in s["audio"]["rulari"]}
    assert (rulari[1]["parti"], rulari[1]["bytes"], rulari[1]["fila"]) == (2, 7, "A")
    assert (rulari[2]["start_ms"], rulari[2]["fila"]) == (45000, "A")
    assert s["stare"] == "ciorna"


async def test_bucata_ramasa_din_ciorna_se_scrie_pe_loc(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """În ciornă pagina se sincronizează doar o dată pe minut: rularea unei bucăți rămase se scrie pe
    loc, ca o repornire a serverului (Render) să n-o piardă înainte de finalizare."""
    sid = await _sesiune_live(client)
    A, C = {"motor": "A"}, {"motor": "C"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=A, json={"timp_ms": 40000})).status_code == 200
    r = await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 1, "parte": 0, "bytes": 4, "fila": "A"})
    assert r.status_code == 200
    ses._sesiuni.clear(), ses._segmente.clear(), ses._rt.clear()
    s = (await client.get(f"{P}/sesiuni/{sid}")).json()
    assert s["stare"] == "ciorna"
    assert [(x["r"], x["parti"], x["bytes"]) for x in s["audio"]["rulari"]] == [(1, 1, 4)]


async def test_bucatile_ramase_nu_trec_peste_alta_fila(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """O bucată rămasă intră doar în rularea filei care a înregistrat-o. O rulare nouă pentru ea se face
    doar dacă nu înregistrează acum o a treia filă: aceea poate alege același număr, iar bucățile ei
    ar fi refuzate."""
    sid = await _sesiune_live(client)
    A, B, C = {"motor": "A"}, {"motor": "B"}, {"motor": "C"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=B, json={"r": 1, "parte": 0, "bytes": 3})).status_code == 200
    r = await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 1, "parte": 1, "bytes": 4, "fila": "A"})
    assert r.status_code == 409 and "altă filă" in r.json()["detail"]
    # B înregistrează: rularea nouă a lui A nu se face nici din C, nici din A
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 2, "parte": 0, "bytes": 4, "fila": "A"})).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 2, "parte": 0, "bytes": 4, "fila": "A"})).status_code == 409
    # B, fila care înregistrează, le poate urca ea: își numerotează rulările după cele rămase
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=B, json={"r": 2, "parte": 0, "bytes": 4, "fila": "A"})).status_code == 200
    rulari = {x["r"]: x for x in ses._sesiuni[sid]["audio"]["rulari"]}
    assert (rulari[1]["fila"], rulari[2]["fila"]) == ("B", "A")


async def test_bucata_urcata_din_nou_nu_se_numara_de_doua_ori(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """O bucată semnată a doua oară (o reîncercare după o cădere de rețea sau o bucată urcată, dar
    rămasă pe disc fiindcă pagina s-a oprit înainte s-o șteargă) e același fișier: octeții ei se
    numără o singură dată."""
    sid = await _sesiune_live(client)
    A, C = {"motor": "A"}, {"motor": "C"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    for parte in (0, 1, 1):
        assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=A, json={"r": 1, "parte": parte, "bytes": 10})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/audio/semnat", params=C, json={"r": 1, "parte": 1, "bytes": 10, "fila": "A"})).status_code == 200
    rulari = {x["r"]: x for x in ses._sesiuni[sid]["audio"]["rulari"]}
    assert (rulari[1]["parti"], rulari[1]["bytes"]) == (2, 20)


async def test_fila_disparuta_isi_pierde_locul(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox, monkeypatch):
    """O filă care a înregistrat și a dispărut fără ciornă (închisă brusc, laptop oprit) nu mai ține
    locul după MOTOR_S: altă filă poate înregistra fără să preia."""
    sid = await _sesiune_live(client)
    monkeypatch.setattr(ses, "MOTOR_S", -1.0)  # locul expiră pe loc
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"motor": "A"})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"motor": "B"})).status_code == 200
    assert (await client.get(f"{P}/sesiuni/{sid}", params={"motor": "C"})).json()["motor_altul"] is False


async def test_ciorna_elibereaza_locul_iar_continuarea_il_ia(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """După „Oprește pentru moment” din A, oricare filă poate continua; cea care continuă înregistrează,
    iar celelalte nu mai pot continua peste ea."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=A, json={"timp_ms": 6000})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/continua", params=B)).json()["stare"] == "live"
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/continua", params=A)).status_code == 409
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=B)).status_code == 200


async def test_o_fila_reincarcata_isi_pastreaza_locul(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Reîncărcarea păstrează id-ul filei: ciorna întârziată a paginii vechi și continuarea paginii noi
    vin de la aceeași filă, deci nimic nu e refuzat."""
    sid = await _sesiune_live(client)
    A = {"motor": "A"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)).status_code == 200  # pagina nouă, aceeași filă
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=A, json={"timp_ms": 6000})).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/continua", params=A)).json()["stare"] == "live"


async def test_fara_id_de_fila_nu_se_blocheaza_nimic(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """O pagină veche, încă deschisă la publicare, nu trimite id: merge ca înainte, iar locul altei
    file rămâne neatins (nu i se pot fura frazele)."""
    sid = await _sesiune_live(client)
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox")).status_code == 200
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"motor": "A"})).status_code == 200
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(1, "V1", 1000, "Merhaba.")], "timp_ms": 5000})).json()
    assert r["ack"] == 1
    assert (await client.post(f"{P}/sesiuni/{sid}/soniox", params={"motor": "B"})).status_code == 409


async def test_oprirea_din_fila_noua_opreste_si_fila_veche(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox):
    """Locul lui A a expirat (fila a înghețat), B l-a luat și a oprit ședința pentru moment înainte ca A
    să revină. La următoarea sincronizare, A (care încă trimite sunet) află că altă filă ține locul și
    se oprește, în loc să readucă ședința în curs, cum face o filă reîncărcată după ciorna paginii ei
    vechi."""
    sid = await _sesiune_live(client)
    A, B = {"motor": "A"}, {"motor": "B"}
    await client.post(f"{P}/sesiuni/{sid}/soniox", params=A)
    ses.runtime(ses._sesiuni[sid])["motor"]["pana"] = 0
    assert (await client.post(f"{P}/sesiuni/{sid}/motor", params=B)).json()["predat"] is True
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params=B, json={"timp_ms": 6000})).status_code == 200
    ra = (await client.post(f"{P}/sesiuni/{sid}/live", params=A, json={"inregistrez": True, "timp_ms": 9000})).json()
    assert ra["stare"] == "ciorna" and ra["motor_altul"] is True
    assert ses._sesiuni[sid]["durata_ms"] == 6000  # ceasul lui A nu mai intră


async def test_din_ciorna_oricare_fila_continua_sau_finalizeaza(client, utilizator, depozit_memorie, claude_simulat, cheie_soniox, monkeypatch):
    """Ședința oprită pentru moment nu mai are înregistrator: o continuă sau o finalizează oricare filă,
    chiar imediat după oprire."""
    async def finalizeaza(s, la_pas):
        s["stare"] = "finala"
        return {"segmente": []}

    monkeypatch.setattr(fin, "finalizeaza", finalizeaza)
    sid = await _sesiune_live(client)
    await client.post(f"{P}/sesiuni/{sid}/soniox", params={"motor": "A"})
    assert (await client.post(f"{P}/sesiuni/{sid}/ciorna", params={"motor": "A"}, json={"timp_ms": 6000})).status_code == 200
    r = await client.post(f"{P}/sesiuni/{sid}/incheie", params={"motor": "B"})
    assert r.status_code == 200, r.text


async def test_unirea_dupa_voce_e_marcata_si_se_poate_desface(client, utilizator, depozit_memorie, claude_simulat):
    """După o continuare, pagina recunoaște după voce un vorbitor vechi sub un cod nou și îi unește
    singură („auto”). Unirea se vede ca atare (în listă și în linia pentru asistent), merge peste tot ca
    una făcută de mână și se desface cu „Separă”."""
    sid = await _sesiune_live(client)
    r = (await client.post(f"{P}/sesiuni/{sid}/live", json={
        "segmente": [_seg(1, "V1", 1000, "Bugün onay akışını konuşacağız."), _seg(2, "V4", 60000, "devam ediyoruz")],
        "ver": 0, "timp_ms": 65000, "evenimente": [
            {"id": "u1", "tip": "uneste", "cod": "V4", "in": "V1", "auto": True},
            {"id": "u2", "tip": "uneste", "cod": "V5", "in": "V2"},
        ]})).json()
    s = ses._sesiuni[sid]
    publici = {v["cod"]: v for v in ses.vorbitori_publici(s)}
    assert publici["V4"]["unit_cu"] == "V1" and publici["V4"]["unit_auto"] is True
    assert publici["V5"]["unit_cu"] == "V2" and publici["V5"]["unit_auto"] is False
    assert ses.cod_efectiv(s, "V4") == "V1"
    linii = [e["text"] for e in s["evenimente"]]
    assert "— V4 și V1 sunt aceeași persoană (recunoscut după voce) —" in linii
    assert "— V5 și V2 sunt aceeași persoană —" in linii
    await client.post(f"{P}/sesiuni/{sid}/live", json={"ver": r["ver"], "timp_ms": 66000, "evenimente": [
        {"id": "u3", "tip": "separa", "cod": "V4"}]})
    assert s["vorbitori"]["V4"]["unit_cu"] is None and s["vorbitori"]["V4"]["unit_auto"] is False
    assert ses.cod_efectiv(s, "V4") == "V4"
