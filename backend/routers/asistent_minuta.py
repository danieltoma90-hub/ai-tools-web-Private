# -*- coding: utf-8 -*-
"""Rutele Asistentului de minută (`/api/asistent-minuta/...`).

Prin proxy-ul Vercel trec doar cereri scurte (60 s, 4,5 MB). Sunetul merge direct la Soniox
(cheie temporară) și direct în Storage (URL semnat). Live, pagina trimite la ~10 s un lot cu
frazele noi și schimbările ei, iar răspunsul aduce cardurile și răspunsurile noi. Generările
lungi (fișa, minuta, încheierea, comparația) sunt joburi cu interogare periodică.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import re
import time
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field

import acces
import claude
import jobs
from asistent import ai, context_db, depozit, final as fin, manuale, soniox
from asistent import invitati as inv
from asistent import minuta as gen_minuta
from asistent import sesiune as ses
from asistent import transcriere as tr

logger = logging.getLogger(__name__)
MODUL = "asistent-minuta"
router = APIRouter(prefix="/asistent-minuta")
_dep = cere = acces.cere_modul(MODUL)

EXT_AUDIO = {".mp3", ".m4a", ".mp4", ".wav", ".webm", ".ogg", ".opus", ".aac", ".flac", ".mov"}
EXT_CONTEXT = {".docx", ".pdf", ".xlsx", ".txt", ".md", ".vtt", ".csv"}
MAX_CONTEXT = 30  # documente bifate într-o ședință
FISA_VALABILA_ZILE = 30


def _email(user) -> str:
    return acces.email_din(user) or "anonymous"


async def _ses(user, sid: str) -> dict:
    try:
        return await ses.obtine(_email(user), sid)
    except ses.SesiuneNegasita:
        raise HTTPException(status_code=404, detail="Ședința nu există sau nu e a ta.")


def _nume_sigur(nume: str) -> str:
    baza = Path(nume or "fisier").name
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(baza).stem)[:60] or "fisier"
    return stem + Path(baza).suffix.lower()


@contextmanager
def _numara_in(s: dict):
    """Costul apelurilor din bloc: la ședință și, dacă rulează într-un job, și la consumul jobului."""
    exterior = claude._consum.get()
    with claude.numara() as c:
        yield c
    ses.adauga_consum(s, c)
    if exterior is not None:
        exterior.uneste(c)


def _porneste_job(background: BackgroundTasks, user, lucrare, mesaj=None) -> dict:
    job_id = jobs.create_job(_email(user), MODUL)
    background.add_task(jobs.ruleaza, job_id, lucrare, mesaj=mesaj)
    return {"job_id": job_id}


# ── starea serviciilor ──────────────────────────────────────────────────────

_stare_cache: dict = {"pana": 0.0, "val": None}


@router.get("/stare")
async def stare(user=Depends(cere)):
    """Ce e configurat: Claude, Soniox (cu soldul), manualele. Soniox se verifică o dată pe minut."""
    if _stare_cache["val"] is None or _stare_cache["pana"] < time.monotonic():
        _stare_cache["val"] = await soniox.verifica()
        _stare_cache["pana"] = time.monotonic() + 60
    return {
        "claude": ai.claude_configurat(),
        "soniox": _stare_cache["val"],
        "manuale": await asyncio.to_thread(manuale.disponibile),
        "module_manuale": manuale.MODULE,
        "modele": ses.MODELE,
        "admin": _email(user) in acces.admin_emails(),
        "preturi": {"soniox_live_ora": soniox.PRET_LIVE_ORA, "soniox_traducere_ora": soniox.PRET_TRADUCERE_ORA,
                    "soniox_asincron_ora": soniox.PRET_ASINCRON_ORA},
    }


@router.get("/catalog")
async def catalog(user=Depends(cere)):
    from skills.scop_core.repertoriu import VERTICALE
    return {"verticale": [{"cheie": k, "nume": v} for k, v in VERTICALE.items()],
            "intrebari_rapide": ai.INTREBARI_RAPIDE}


# ── partenerii și fișa ──────────────────────────────────────────────────────

class PartenerIn(BaseModel):
    nume: str
    tara: str = ""
    domeniu: str = ""


@router.get("/parteneri")
async def lista_parteneri(user=Depends(cere)):
    return await asyncio.to_thread(ses.parteneri, _email(user))


@router.post("/parteneri")
async def adauga_partener(req: PartenerIn, user=Depends(cere)):
    try:
        return await asyncio.to_thread(ses.adauga_partener, _email(user), req.nume, req.tara, req.domeniu)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


def _fisa(email: str, pid: str) -> dict | None:
    return depozit.citeste_json(f"{depozit.cale_partener(email, pid)}/fisa.json")


@router.get("/parteneri/{pid}/fisa")
async def citeste_fisa(pid: str, user=Depends(cere)):
    fisa = await asyncio.to_thread(_fisa, _email(user), pid)
    veche = False
    if fisa and fisa.get("generat_la"):
        try:
            veche = (date.today() - date.fromisoformat(fisa["generat_la"])).days > FISA_VALABILA_ZILE
        except ValueError:
            pass
    return {"fisa": fisa, "veche": veche}


class FisaIn(BaseModel):
    model: str = "claude-opus-5-5"


@router.post("/parteneri/{pid}/fisa")
async def genereaza_fisa(pid: str, req: FisaIn, background: BackgroundTasks, user=Depends(cere)):
    email = _email(user)
    p = await asyncio.to_thread(ses.partener, email, pid)
    if p is None:
        raise HTTPException(status_code=404, detail="Partener necunoscut")
    if not ai.claude_configurat():
        raise HTTPException(status_code=503, detail="ANTHROPIC_API_KEY lipsă pe server")
    model = req.model if req.model in ses.MODELE else "claude-opus-5-5"

    async def lucrare() -> dict:
        fisa = await ai.fisa_partener(p["nume"], p.get("tara", ""), p.get("domeniu", ""), model)
        await asyncio.to_thread(depozit.scrie_json, f"{depozit.cale_partener(email, pid)}/fisa.json", fisa)
        return {"fisa": fisa}

    return _porneste_job(background, user, lucrare)


class CalibrareIn(BaseModel):
    partener_id: str = ""
    domeniu: str = ""
    subiect: str = ""
    context_titluri: list[str] = Field(default_factory=list)
    model: str = "claude-opus-5-5"


@router.post("/calibrare")
async def calibrare(req: CalibrareIn, background: BackgroundTasks, user=Depends(cere)):
    if not ai.claude_configurat():
        raise HTTPException(status_code=503, detail="ANTHROPIC_API_KEY lipsă pe server")
    email = _email(user)

    async def lucrare() -> dict:
        fisa = await asyncio.to_thread(_fisa, email, req.partener_id) if req.partener_id else None
        subiecte = await ai.calibreaza(req.subiect, req.domeniu, fisa, req.context_titluri,
                                       req.model if req.model in ses.MODELE else "claude-opus-5-5")
        return {"subiecte": subiecte}

    return _porneste_job(background, user, lucrare)


@router.get("/job/{job_id}")
async def job(job_id: str, user=Depends(cere)):
    j = jobs.get_job(job_id)
    if j is None:
        raise HTTPException(status_code=404, detail="Job negăsit sau expirat")
    return j


# ── ședințele ───────────────────────────────────────────────────────────────

@router.get("/sesiuni")
async def lista_sesiuni(user=Depends(cere)):
    email = _email(user)
    index, parteneri = await asyncio.gather(asyncio.to_thread(ses.index, email),
                                            asyncio.to_thread(ses.parteneri, email))
    return {"sesiuni": index, "parteneri": parteneri,
            "audio_total_bytes": sum(x.get("audio_bytes", 0) for x in index)}


class SesiuneNoua(BaseModel):
    partener_id: str
    subiect: str = ""
    din_sesiune: str = ""


@router.post("/sesiuni")
async def sesiune_noua(req: SesiuneNoua, user=Depends(cere)):
    email = _email(user)
    p = await asyncio.to_thread(ses.partener, email, req.partener_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Alege sau adaugă întâi partenerul.")
    setari, context = None, None
    if req.din_sesiune:  # pornirea rapidă: setările și contextul ultimei ședințe cu același partener
        try:
            veche = await ses.obtine(email, req.din_sesiune)
            setari = {k: v for k, v in veche["setari"].items()}
            context = [d for d in veche["context"]["documente"]]
            if veche["stare"] != "pregatire":  # iar ședința aceea intră și ea, prin minuta ei
                doc = context_db.doc_sesiune(ses.rezumat(veche), p["id"])
                context = [d for d in context if d.get("id") != doc["id"]][-(MAX_CONTEXT - 1):] + [doc]
        except ses.SesiuneNegasita:
            pass
    s = ses.noua(email, {"id": p["id"], "nume": p["nume"], "tara": p.get("tara", "")}, req.subiect, setari,
                 context=context)
    if not s["setari"]["domeniu"] and p.get("domeniu"):
        s["setari"]["domeniu"] = p["domeniu"]
    if not s["setari"]["glosar"]:
        s["setari"]["glosar"] = (await asyncio.to_thread(ses.glosar_partener, email, p["id"]))[:400]
    ses.inregistreaza(s, [])
    await ses.salveaza(s, fortat=True)
    await asyncio.to_thread(ses.actualizeaza_index, s)
    return ses.public(s)


@router.get("/sesiuni/{sid}")
async def citeste_sesiune(sid: str, motor: str = "", user=Depends(cere)):
    s = await _ses(user, sid)
    final = None
    if s["stare"] in ("finala", "transcrisa", "procesare"):
        final = await asyncio.to_thread(depozit.citeste_json, f"{depozit.cale_sesiune(s['email'], sid)}/final.json")
    return {**ses.public(s), "final_date": final, "motor_altul": ses.motor_altul(s, motor)}


# `motor` (pe drumurile de mai jos): id-ul filei din care vine cererea; vezi ses.motor_altul
ALTA_FILA = "Ședința se înregistrează în altă filă sau pe alt dispozitiv."


def _doar_fila_care_inregistreaza(s: dict, motor: str) -> None:
    if ses.motor_altul(s, motor):
        raise HTTPException(status_code=409, detail=ALTA_FILA)


class SesiuneModif(BaseModel):
    subiect: str | None = None
    setari: dict | None = None
    agenda: list | None = None
    context: list | None = None


@router.patch("/sesiuni/{sid}")
async def modifica_sesiune(sid: str, req: SesiuneModif, user=Depends(cere)):
    s = await _ses(user, sid)
    if req.subiect is not None:
        s["subiect"] = req.subiect.strip()[:200]
    if req.setari is not None:
        s["setari"] = ses.curata_setari(req.setari, s["setari"])
    if req.agenda is not None and s["stare"] == "pregatire":
        s["agenda"] = ses.agenda_din(req.agenda)
    if req.context is not None and s["stare"] == "pregatire":
        s["context"]["documente"] = [d for d in req.context if isinstance(d, dict) and d.get("sursa") and d.get("cale")][:MAX_CONTEXT]
    ses.schimbat(s)
    await ses.salveaza(s, fortat=True)
    await asyncio.to_thread(ses.actualizeaza_index, s)
    return ses.public(s)


@router.delete("/sesiuni/{sid}")
async def sterge_sesiune(sid: str, user=Depends(cere)):
    s = await _ses(user, sid)
    from storage import delete_file
    for m in s.get("minute") or []:
        try:
            await asyncio.to_thread(delete_file, m["storage_path"])
        except Exception:
            pass
    n = await asyncio.to_thread(depozit.sterge_dosar, depozit.cale_sesiune(s["email"], sid))
    await asyncio.to_thread(ses.actualizeaza_index, s, True)
    ses.uita(sid)
    return {"sters": True, "obiecte": n}


# ── contextul ───────────────────────────────────────────────────────────────

@router.get("/sesiuni/{sid}/context/cauta")
async def cauta_context(sid: str, q: str = "", user=Depends(cere)):
    s = await _ses(user, sid)
    rez = await asyncio.to_thread(context_db.cauta, s["email"], s["partener"], q or s["subiect"], sid)
    return {"rezultate": rez}


@router.get("/sesiuni/{sid}/context/minute")
async def minute_context(sid: str, user=Depends(cere)):
    """Minutele făcute cu asistentul, de bifat pentru context: întâi cele cu partenerul ședinței."""
    s = await _ses(user, sid)
    return {"minute": await asyncio.to_thread(context_db.minute, s["email"], s["partener"], sid)}


class FisierIn(BaseModel):
    filename: str
    bytes: int = 0


@router.post("/sesiuni/{sid}/context/semnat")
async def semneaza_context(sid: str, req: FisierIn, user=Depends(cere)):
    s = await _ses(user, sid)
    nume = _nume_sigur(req.filename)
    if Path(nume).suffix not in EXT_CONTEXT:
        raise HTTPException(status_code=422, detail="Contextul poate fi .docx, .pdf, .xlsx, .txt sau .vtt")
    cale = f"{depozit.cale_sesiune(s['email'], sid)}/context/{nume}"
    return await asyncio.to_thread(depozit.url_incarcare, cale)


# ── pornirea ────────────────────────────────────────────────────────────────

class PornireIn(BaseModel):
    sursa: str = "live"
    acord: bool = False


async def _bloc_context(s: dict) -> str:
    rt = ses.runtime(s)
    if rt.get("bloc_context") is None:
        cale = f"{depozit.cale_sesiune(s['email'], s['id'])}/context.txt"
        date = await asyncio.to_thread(depozit.citeste_bytes, cale)
        rt["bloc_context"] = date.decode("utf-8") if date else ai.text_bloc_context(s, "", None)
    return rt["bloc_context"]


@router.post("/sesiuni/{sid}/porneste")
async def porneste(sid: str, req: PornireIn, user=Depends(cere)):
    s = await _ses(user, sid)
    if req.sursa == "live" and not req.acord:
        raise HTTPException(status_code=422, detail="Înregistrarea pornește doar după acordul participanților.")
    if s["stare"] not in ("pregatire", "transcrisa", "live"):
        raise HTTPException(status_code=409, detail="Ședința a fost deja încheiată.")
    email = s["email"]
    if s["stare"] != "live":
        text_docs = await asyncio.to_thread(context_db.text_documente, email, s["context"]["documente"])
        fisa = await asyncio.to_thread(_fisa, email, s["partener"]["id"])
        bloc = ai.text_bloc_context(s, text_docs, fisa)
        await asyncio.to_thread(depozit.scrie_bytes, f"{depozit.cale_sesiune(email, sid)}/context.txt",
                                bloc.encode("utf-8"), "text/plain; charset=utf-8")
        ses.runtime(s)["bloc_context"] = bloc
        s["context"]["caractere"] = len(text_docs)
        if req.sursa == "live":
            s["acord"] = {"ora": ses.acum_iso()}
        s["stare"] = "live"
        primul = next((t for t in s["agenda"]), None)
        if primul and not s["treceri"]:
            ses.treci_la_subiect(s, primul["id"], 0, schimbare=False)
        ses.schimbat(s)
        await asyncio.to_thread(ses.salveaza_glosar_partener, email, s["partener"]["id"],
                                s["setari"]["glosar"] + [p["nume"] for p in s["setari"]["participanti"]])
    await ses.salveaza(s, fortat=True)
    await asyncio.to_thread(ses.actualizeaza_index, s)
    return ses.public(s)


@router.post("/sesiuni/{sid}/soniox")
async def cheie_soniox(sid: str, traducere: str = "", motor: str = "", user=Depends(cere)):
    """Cheia unui flux live. Fără `traducere`: fluxul gazdei, în limba aleasă de ea. Cu `traducere`:
    un flux pentru invitații care citesc în limba aceea (o cheie pe flux: Soniox o folosește o dată)."""
    s = await _ses(user, sid)
    if s["stare"] != "live":
        raise HTTPException(status_code=409, detail="Ședința nu e pornită.")
    if traducere and traducere not in inv.LIMBI:
        raise HTTPException(status_code=422, detail="Traducerea poate fi în tr, en sau ro.")
    _doar_fila_care_inregistreaza(s, motor)
    ses.ia_locul(s, motor)
    config = fin.config_soniox(s, cu_traducere=True, live=True)
    if traducere:
        config["translation"] = {"type": "one_way", "target_language": traducere}
    try:
        return {**await soniox.cheie_temporara(), "config": config}
    except soniox.SonioxNeconfigurat as e:
        raise HTTPException(status_code=503, detail=str(e))
    except soniox.EroareSoniox as e:
        raise HTTPException(status_code=502, detail=str(e))


class AudioIn(BaseModel):
    r: int = Field(ge=1, le=99)
    parte: int = Field(ge=0, le=99999)
    bytes: int = 0
    start_ms: int = 0
    # o bucată rămasă pe disc de la o pagină închisă sau oprită brusc, urcată acum de pagina următoare:
    # id-ul filei care a înregistrat-o (rularea e a aceleia)
    fila: str = Field(default="", max_length=100)


@router.post("/sesiuni/{sid}/audio/semnat")
async def semneaza_audio(sid: str, req: AudioIn, motor: str = "", user=Depends(cere)):
    s = await _ses(user, sid)
    ramasa = bool(req.fila)
    # o bucată rămasă urcă și după ce ședința a fost oprită pentru moment (ciorna a plecat la închiderea
    # paginii, cu bucata încă neurcată)
    if s["stare"] != "live" and not (ramasa and s["stare"] == "ciorna"):
        raise HTTPException(status_code=409, detail="Ședința nu e pornită.")
    fila = req.fila or motor
    rulare = next((x for x in s["audio"]["rulari"] if x["r"] == req.r), None)
    if rulare is None:
        # o rulare nouă doar din fila care înregistrează; bucățile unei rulări începute se primesc și
        # după o preluare, ca sunetul de dinaintea ei să nu se piardă
        if not ramasa:
            _doar_fila_care_inregistreaza(s, motor)
        elif ses.motor_altul(s, motor) and ses.motor_altul(s, req.fila):
            # rularea unei bucăți rămase, doar cât nu înregistrează o a treia filă: aceea poate alege
            # același număr, iar bucățile ei ar fi refuzate
            raise HTTPException(status_code=409, detail=ALTA_FILA)
        rulare = {"r": req.r, "start_ms": max(0, req.start_ms), "parti": 0, "bytes": 0}
        if fila:
            rulare["fila"] = fila
        s["audio"]["rulari"].append(rulare)
    elif fila and rulare.get("fila", fila) != fila:
        # același număr ales de două file (rularea celeilalte nu urcase încă nimic): bucățile uneia
        # le-ar acoperi pe ale celeilalte
        raise HTTPException(status_code=409, detail=ALTA_FILA)
    # o bucată semnată din nou (o reîncercare, o bucată rămasă care urcase deja) e același fișier
    if req.parte >= rulare["parti"]:
        rulare["bytes"] += max(0, req.bytes)
    rulare["parti"] = max(rulare["parti"], req.parte + 1)
    ses.schimbat(s)
    # în ciornă pagina se sincronizează rar: rularea bucății rămase se scrie pe loc, ca o repornire a
    # serverului înainte de finalizare să n-o piardă (bucata e în depozit, dar finalizarea n-ar ști de ea)
    if s["stare"] != "live":
        await ses.salveaza(s, fortat=True)
    cale = f"{depozit.cale_sesiune(s['email'], sid)}/audio/r{req.r}-{req.parte:05d}.webm"
    return await asyncio.to_thread(depozit.url_incarcare, cale)


@router.get("/sesiuni/{sid}/audio/{r}")
async def asculta(sid: str, r: int, user=Depends(cere)):
    """Adresele de redare ale unei rulări: fișierul reunit sau, cât ședința e în curs, bucățile."""
    s = await _ses(user, sid)
    dosar = f"{depozit.cale_sesiune(s['email'], sid)}/audio"
    nume = [i["name"] for i in await asyncio.to_thread(depozit.listeaza, dosar)]
    if f"r{r}.webm" in nume:
        return {"urls": [await asyncio.to_thread(depozit.url_descarcare, f"{dosar}/r{r}.webm", 3600)]}
    parti = sorted(n for n in nume if re.fullmatch(rf"r{r}-\d{{5}}\.webm", n))
    urls = [await asyncio.to_thread(depozit.url_descarcare, f"{dosar}/{p}", 3600) for p in parti]
    return {"urls": urls}


# ── live ────────────────────────────────────────────────────────────────────

class LotLive(BaseModel):
    segmente: list[dict] = Field(default_factory=list)
    evenimente: list[dict] = Field(default_factory=list)
    ver: int = 0
    timp_ms: int = 0
    soniox_s: dict = Field(default_factory=dict)
    # fila trimite sunet acum: își reînnoiește locul de înregistrator
    inregistrez: bool = False


def _aplica_lot(s: dict, segmente: list[dict], evenimente: list[dict], timp_ms: int, soniox_s: dict) -> None:
    """Frazele, schimbările și secundele Soniox trimise de pagină: la fiecare sincronizare și, la
    închiderea paginii, odată cu ciorna."""
    ses.adauga_segmente(s, segmente)
    ses.aplica_evenimente(s, evenimente)
    s["durata_ms"] = max(s.get("durata_ms", 0), int(timp_ms or 0))
    for cheie, camp in (("live", "soniox_live_s"), ("traducere", "soniox_traducere_s"),
                        ("invitati", "soniox_invitati_s")):
        try:
            s["cost"][camp] = max(s["cost"].get(camp, 0.0), float(soniox_s.get(cheie) or 0))
        except (TypeError, ValueError):
            pass


@router.post("/sesiuni/{sid}/live")
async def live(sid: str, lot: LotLive, motor: str = "", user=Depends(cere)):
    """Lotul paginii. În ciornă se primește tot (ce face gazda între timp și ultimele fraze rămase
    netrimise la oprire); asistentul nu scanează însă nimic cât ședința e oprită. Din fila care doar
    citește (altă filă înregistrează) intră doar ce schimbă gazda: frazele, ceasul și secundele Soniox
    le trimite fila care înregistrează, iar ale unei file care a pierdut locul s-ar dubla cu ale ei."""
    s = await _ses(user, sid)
    altul = ses.motor_altul(s, motor)
    # altă filă a cerut înregistrarea: fila asta își oprește sunetul și predă locul (/predare)
    predare = s["stare"] == "live" and ses.predare_ceruta(s, motor)
    if not ses.in_sedinta(s):
        return {**ses.raspuns_live(s, lot.ver), "stare": s["stare"], "motor_altul": altul, "predare": predare}
    if altul:
        _aplica_lot(s, [], lot.evenimente, 0, {})
    else:
        if lot.inregistrez:
            ses.ia_locul(s, motor)
        _aplica_lot(s, lot.segmente, lot.evenimente, lot.timp_ms, lot.soniox_s)
    motiv = None if altul else ai.scanare_datorata(s, int(lot.timp_ms or 0))
    if motiv:
        bloc = await _bloc_context(s)
        ses.runtime(s)["scan"] = ai.porneste_in_fundal(ai.scaneaza(s, motiv, bloc))
    await ses.salveaza(s)
    return {**ses.raspuns_live(s, lot.ver), "stare": s["stare"], "motor_altul": altul, "predare": predare}


# ── ciorna: oprirea pentru moment și continuarea ────────────────────────────

class CiornaIn(BaseModel):
    timp_ms: int = Field(0, ge=0)
    # la închiderea paginii, ultimul lot vine odată cu ciorna, într-o singură cerere: marcajul
    # opririi se așază după ultima frază
    segmente: list[dict] = Field(default_factory=list)
    evenimente: list[dict] = Field(default_factory=list)
    soniox_s: dict = Field(default_factory=dict)


def _stare_scurta(s: dict) -> dict:
    """Răspunsul trecerilor ciornă ↔ live: pagina are deja frazele, deci nu le mai primește o dată."""
    return {"stare": s["stare"], "durata_ms": s.get("durata_ms", 0), "ver": s["ver"]}


@router.post("/sesiuni/{sid}/ciorna")
async def opreste_pentru_moment(sid: str, req: CiornaIn, motor: str = "", user=Depends(cere)):
    """Ședința oprită pentru moment (o pauză lungă): pagina a oprit deja sunetul, fluxurile Soniox și
    înregistrarea și a trimis ultimele fraze (sau le trimite acum, dacă se închide). Rămâne la „În
    ședință”, de unde se continuă sau se finalizează; se scrie pe loc, ca pagina să poată fi închisă."""
    s = await _ses(user, sid)
    if s["stare"] == "ciorna":
        return _stare_scurta(s)
    if s["stare"] != "live":
        raise HTTPException(status_code=409, detail="Doar o ședință în curs se poate opri pentru moment.")
    _doar_fila_care_inregistreaza(s, motor)
    _aplica_lot(s, req.segmente, req.evenimente, req.timp_ms, req.soniox_s)
    ses.opreste_pentru_moment(s, req.timp_ms)
    # locul rămâne încă MOTOR_S la fila care a oprit: o filă care înregistra fără să știe că i s-a
    # preluat locul află la următoarea sincronizare că trebuie să se oprească (fila care a trimis
    # ciorna, de exemplu înainte de reîncărcare, continuă însă ședința, fiind aceeași filă)
    ses.elibereaza_locul(s)
    ses.ia_locul(s, motor)
    await ses.salveaza(s, fortat=True)
    await asyncio.to_thread(ses.actualizeaza_index, s)
    return _stare_scurta(s)


@router.post("/sesiuni/{sid}/continua")
async def continua(sid: str, motor: str = "", user=Depends(cere)):
    """Ciorna devine iar ședință live; pagina pornește apoi sunetul și fluxurile. Din ciornă continuă
    oricare filă, iar ea devine cea care înregistrează."""
    s = await _ses(user, sid)
    if s["stare"] == "live":
        _doar_fila_care_inregistreaza(s, motor)
        ses.ia_locul(s, motor)
        return _stare_scurta(s)
    if s["stare"] != "ciorna":
        raise HTTPException(status_code=409, detail="Ședința nu e oprită pentru moment.")
    ses.continua(s)
    ses.ia_locul(s, motor)
    ses.renunta_la_preluare(s)
    await ses.salveaza(s, fortat=True)
    await asyncio.to_thread(ses.actualizeaza_index, s)
    return _stare_scurta(s)


@router.post("/sesiuni/{sid}/motor")
async def preia_inregistrarea(sid: str, motor: str = "", user=Depends(cere)):
    """„Preia înregistrarea aici”, cerut din secundă în secundă cât pagina așteaptă. Cât altă filă ține
    locul, cererea doar se notează (`predat`: false): fila aceea află la următoarea sincronizare, își
    oprește sunetul, își trimite tot și predă locul (/predare). Fără altă filă care înregistrează,
    locul se dă pe loc (`predat`: true). Dacă ședința a fost oprită între timp pentru moment, pagina o
    continuă din ciornă."""
    s = await _ses(user, sid)
    if not motor:
        raise HTTPException(status_code=422, detail="Lipsește id-ul filei.")
    if s["stare"] == "ciorna":
        return {**_stare_scurta(s), "predat": False}
    if s["stare"] != "live":
        raise HTTPException(status_code=409, detail="Ședința nu e pornită.")
    if ses.motor_altul(s, motor):
        ses.cere_preluarea(s, motor)
        return {**_stare_scurta(s), "predat": False}
    ses.ia_locul(s, motor)
    ses.renunta_la_preluare(s)
    return {**_stare_scurta(s), "predat": True}


class PredareIn(BaseModel):
    timp_ms: int = Field(0, ge=0)


@router.post("/sesiuni/{sid}/predare")
async def preda_inregistrarea(sid: str, req: PredareIn, motor: str = "", user=Depends(cere)):
    """Fila care înregistra și-a oprit sunetul la cererea altei file, și-a urcat înregistrarea și și-a
    trimis ultimele fraze: locul trece la fila care l-a cerut, iar ședința rămâne în curs, de unde o
    continuă aceea (fără ciornă între ele: o filă care s-ar sincroniza atunci ar vedea ședința oprită)."""
    s = await _ses(user, sid)
    if s["stare"] != "live":
        return _stare_scurta(s)
    _doar_fila_care_inregistreaza(s, motor)
    s["durata_ms"] = max(s.get("durata_ms", 0), req.timp_ms)
    ses.preda_locul(s)
    await ses.salveaza(s)
    return _stare_scurta(s)


# ── invitații: intră cu linkul ședinței, fără cont (drumurile lor sunt în routers/traducere_live.py) ──

def _invitatii(s: dict) -> dict:
    return {"link": s.get("link"), "invitati": inv.stare_invitati(s)}


@router.post("/sesiuni/{sid}/link")
async def deschide_link(sid: str, user=Depends(cere)):
    """Deschide linkul invitaților sau îl schimbă (cei intrați cu cel vechi ies). Doar cât ședința e live."""
    s = await _ses(user, sid)
    try:
        inv.link_nou(s)
    except inv.EroareInvitat as e:
        raise HTTPException(status_code=e.cod, detail=str(e))
    ses.schimbat(s)
    await ses.salveaza(s, fortat=True)  # după o repornire a serverului, invitații reintră cu același link
    return _invitatii(s)


@router.delete("/sesiuni/{sid}/link")
async def opreste_link(sid: str, user=Depends(cere)):
    s = await _ses(user, sid)
    inv.opreste_link(s)
    ses.schimbat(s)
    await ses.salveaza(s, fortat=True)
    return _invitatii(s)


@router.delete("/sesiuni/{sid}/invitati/{id_invitat}")
async def scoate_invitat(sid: str, id_invitat: str, user=Depends(cere)):
    """Scoate un invitat (doar din memorie: despre invitați nu se salvează nimic)."""
    s = await _ses(user, sid)
    inv.scoate(s, id_invitat)
    return {"invitati": inv.stare_invitati(s)}


@router.post("/sesiuni/{sid}/invitati/bilet")
async def bilet_gazda(sid: str, user=Depends(cere)):
    """Biletul cu care laptopul gazdei trimite frazele invitaților direct la backend."""
    s = await _ses(user, sid)
    return {"bilet": inv.bilet(sid, s["email"], "gazda")}


class IntrebareIn(BaseModel):
    text: str
    cu_manual: bool = False


@router.post("/sesiuni/{sid}/intrebare")
async def intrebare(sid: str, req: IntrebareIn, user=Depends(cere)):
    s = await _ses(user, sid)
    text = req.text.strip()[:2000]
    if not text:
        raise HTTPException(status_code=422, detail="Întrebarea e goală.")
    if not ai.claude_configurat():
        raise HTTPException(status_code=503, detail="ANTHROPIC_API_KEY lipsă pe server")
    item = {"id": ses._id(), "intrebare": text, "raspuns": "", "stare": "in_curs", "cu_manual": req.cu_manual,
            "ms": s.get("durata_ms", 0), "ver": ses.schimbat(s)}
    s["discutie"].append(item)
    bloc = await _bloc_context(s)
    ai.porneste_in_fundal(ai.raspunde_intrebarii(s, item, bloc))
    return item


# ── încheierea și înregistrările încărcate ──────────────────────────────────

def _consum_live(s: dict) -> claude.Consum:
    c = s["cost"]
    return claude.Consum(apeluri=c["apeluri"], intrare=c["intrare"], iesire=c["iesire"],
                         cache_citit=c["cache_citit"], cache_scris=c["cache_scris"],
                         cost_usd=c["claude_usd"], eforturi={"low", "medium"})


@router.post("/sesiuni/{sid}/incheie")
async def incheie(sid: str, background: BackgroundTasks, motor: str = "", user=Depends(cere)):
    s = await _ses(user, sid)
    if s["stare"] not in ("live", "ciorna", "transcrisa", "finala", "procesare"):
        raise HTTPException(status_code=409, detail="Ședința nu a pornit.")
    if s["stare"] == "live":
        _doar_fila_care_inregistreaza(s, motor)  # din ciornă finalizează oricare filă
    ses.elibereaza_locul(s)
    rt = ses.runtime(s)
    if rt.get("scan") and not rt["scan"].done():
        try:
            await asyncio.wait_for(asyncio.shield(rt["scan"]), timeout=20)
        except Exception:
            pass
    if s["stare"] in ("live", "ciorna", "transcrisa"):
        import consum
        consum.inregistreaza(MODUL, s["email"], _consum_live(s), True)
    s["stare"] = "procesare"
    inv.incheie(s)  # linkul dispare, iar invitații nu mai văd nimic din ședință
    ses.schimbat(s)
    await ses.salveaza(s, fortat=True)

    async def lucrare() -> dict:
        try:
            with _numara_in(s):
                rezultat = await fin.finalizeaza(s, lambda pas: jobs.set_step(job["job_id"], pas))
        except Exception:
            s["stare"] = "finala"
            s["final"] = {"stare": "eroare", "eroare": "Încheierea a eșuat; reîncearcă.", "avertizari": []}
            raise
        finally:
            await ses.salveaza(s, fortat=True)
            await asyncio.to_thread(ses.actualizeaza_index, s)
        return {"final": rezultat, "sesiune": ses.public(s)}

    job = _porneste_job(background, user, lucrare)
    return job


class InregistrareSemnat(BaseModel):
    filename: str
    bytes: int = 0
    tip: str = "audio"


@router.post("/sesiuni/{sid}/inregistrare/semnat")
async def semneaza_inregistrare(sid: str, req: InregistrareSemnat, user=Depends(cere)):
    s = await _ses(user, sid)
    if s["stare"] not in ("pregatire", "transcrisa"):
        raise HTTPException(status_code=409, detail="Ședința a pornit deja.")
    if req.bytes > depozit.MAX_FISIER:
        raise HTTPException(status_code=413, detail="Înregistrarea convertită depășește 50 MB.")
    tinta = "audio/sursa.vtt" if req.tip == "vtt" else "audio/r1.webm"
    return await asyncio.to_thread(depozit.url_incarcare, f"{depozit.cale_sesiune(s['email'], sid)}/{tinta}")


class InregistrareIn(BaseModel):
    tip: str = "audio"
    bytes: int = 0


@router.post("/sesiuni/{sid}/inregistrare")
async def proceseaza_inregistrare(sid: str, req: InregistrareIn, background: BackgroundTasks, user=Depends(cere)):
    s = await _ses(user, sid)
    if req.tip not in ("audio", "vtt"):
        raise HTTPException(status_code=422, detail="Tipul înregistrării e audio sau vtt.")
    if req.tip == "audio" and not soniox.configurat():
        raise HTTPException(status_code=503, detail="Transcrierea nu e configurată: lipsește SONIOX_API_KEY pe server.")
    if req.tip == "audio":
        s["audio"]["rulari"] = [{"r": 1, "start_ms": 0, "parti": 1, "bytes": req.bytes, "reunit": True}]

    async def lucrare() -> dict:
        rezultat = await fin.proceseaza_inregistrare(s, req.tip, lambda pas: jobs.set_step(job["job_id"], pas))
        await ses.salveaza(s, fortat=True)
        await asyncio.to_thread(ses.actualizeaza_index, s)
        return {"final": rezultat, "sesiune": ses.public(s)}

    job = _porneste_job(background, user, lucrare)
    return job


@router.get("/sesiuni/{sid}/final")
async def citeste_final(sid: str, user=Depends(cere)):
    s = await _ses(user, sid)
    return await asyncio.to_thread(depozit.citeste_json, f"{depozit.cale_sesiune(s['email'], sid)}/final.json") or {}


class FinalModif(BaseModel):
    vorbitori: dict = Field(default_factory=dict)
    corectura: dict | None = None
    pentru_minuta: list | None = None


@router.patch("/sesiuni/{sid}/final")
async def modifica_final(sid: str, req: FinalModif, user=Depends(cere)):
    """După ședință: numele vorbitorilor, corecturile de cuvinte (notate pe limbă) și lista „Pentru minută”."""
    s = await _ses(user, sid)
    cale = f"{depozit.cale_sesiune(s['email'], sid)}/final.json"
    final = await asyncio.to_thread(depozit.citeste_json, cale) or {"segmente": []}
    for cod, val in req.vorbitori.items():
        v = ses.vorbitor(s, cod)
        v["nume"] = str((val or {}).get("nume", "")).strip()[:80]
        v["cum"] = str((val or {}).get("cum", "") or ("numit de tine" if v["nume"] else ""))[:120]
        v["ver"] = s["ver"] + 1
    if req.corectura:
        n, inainte, dupa = req.corectura.get("n"), str(req.corectura.get("inainte", "")), str(req.corectura.get("dupa", ""))
        seg = next((x for x in final["segmente"] if x["n"] == n), None)
        if seg is not None and inainte and inainte in seg["text"]:
            seg["text"] = seg["text"].replace(inainte, dupa, 1)
            seg["nesigure"] = []
            s["corecturi"].append({"ms": seg["start"], "limba": seg.get("limba", ""), "inainte": inainte,
                                   "dupa": dupa, "cuvinte": len(seg["text"].split())})
            await asyncio.to_thread(depozit.scrie_json, cale, final)
    if req.pentru_minuta is not None:
        s["pentru_minuta"] = [
            {"id": str(i.get("id") or ses._id()), "tip": i.get("tip", "deschis"), "text": str(i.get("text", ""))[:1000],
             "ms": int(i.get("ms") or 0), "sursa": i.get("sursa", "utilizator"), "ver": s["ver"] + 1}
            for i in req.pentru_minuta if isinstance(i, dict) and str(i.get("text", "")).strip()]
    ses.schimbat(s)
    await ses.salveaza(s, fortat=True)
    return {**ses.public(s), "final_date": final, "rata_corecturi": rata_corecturi(s, final)}


def rata_corecturi(s: dict, final: dict) -> dict:
    """Câte cuvinte au fost corectate, pe limbă: datele pentru taskul de corectitudine ≥ 95%."""
    total: dict[str, int] = {}
    for x in final.get("segmente") or []:
        total[x.get("limba") or "?"] = total.get(x.get("limba") or "?", 0) + len(x["text"].split())
    corectate: dict[str, int] = {}
    for c in s.get("corecturi") or []:
        corectate[c.get("limba") or "?"] = corectate.get(c.get("limba") or "?", 0) + max(1, len(c["inainte"].split()))
    return {l: {"cuvinte": total.get(l, 0), "corectate": corectate.get(l, 0),
                "rata": round(corectate.get(l, 0) / total[l] * 100, 2) if total.get(l) else 0}
            for l in sorted(set(total) | set(corectate))}


@router.post("/sesiuni/{sid}/vtt-nume/semnat")
async def semneaza_vtt_nume(sid: str, req: FisierIn, user=Depends(cere)):
    s = await _ses(user, sid)
    return await asyncio.to_thread(depozit.url_incarcare, f"{depozit.cale_sesiune(s['email'], sid)}/compara/teams.vtt")


@router.post("/sesiuni/{sid}/vtt-nume")
async def nume_din_vtt(sid: str, user=Depends(cere)):
    s = await _ses(user, sid)
    baza = depozit.cale_sesiune(s["email"], sid)
    date = await asyncio.to_thread(depozit.citeste_bytes, f"{baza}/compara/teams.vtt")
    final = await asyncio.to_thread(depozit.citeste_json, f"{baza}/final.json") or {}
    if not date:
        raise HTTPException(status_code=404, detail="VTT-ul nu s-a încărcat.")
    replici = tr.citeste_vtt(date.decode("utf-8", errors="ignore"))
    return {"propuneri": tr.nume_din_vtt(final.get("segmente") or ses.segmente(s), replici)}


# ── minuta și comparația ────────────────────────────────────────────────────

class MinutaIn(BaseModel):
    marcaje: bool = True
    limba: str = "ro"
    structura: str = "standard"
    detaliu: str = "standard"
    agenda_capitole: bool = True


@router.post("/sesiuni/{sid}/minuta")
async def minuta(sid: str, req: MinutaIn, background: BackgroundTasks, user=Depends(cere)):
    s = await _ses(user, sid)
    if s["stare"] != "finala":
        raise HTTPException(status_code=409, detail="Încheie întâi ședința.")
    if not ai.claude_configurat():
        raise HTTPException(status_code=503, detail="ANTHROPIC_API_KEY lipsă pe server")
    optiuni = {"marcaje": req.marcaje, "limba": req.limba if req.limba in ("ro", "en") else "ro",
               "structura": req.structura if req.structura in ("standard", "fitgap") else "standard",
               "detaliu": req.detaliu if req.detaliu in ("standard", "complet") else "standard"}
    autor = acces.nume_utilizator(user)

    async def lucrare() -> dict:
        baza = depozit.cale_sesiune(s["email"], sid)
        final = await asyncio.to_thread(depozit.citeste_json, f"{baza}/final.json") or {}
        segmente = final.get("segmente") or ses.segmente(s)
        if not segmente:
            raise ValueError("Ședința nu are transcriere.")
        titluri = {t["id"]: t["titlu"] for t in s["agenda"]}
        text = tr.text_transcriere(segmente, ses.nume_coduri(s), treceri=s["treceri"], titluri=titluri)
        ctx = await asyncio.to_thread(depozit.citeste_bytes, f"{baza}/context.txt")
        with _numara_in(s):
            docx_path, preview = await gen_minuta.genereaza(
                s, text, context_text=(ctx.decode("utf-8") if ctx else ""), optiuni=optiuni,
                agenda_capitole=req.agenda_capitole, intervale=final.get("intervale") or {}, autor=autor,
                on_step=lambda pas: jobs.set_step(job["job_id"], pas))
        try:
            prefix = "Minutes" if optiuni["limba"] == "en" else "Minuta"
            nume_client = re.sub(r"[^A-Za-z0-9]+", "_", s["partener"].get("nume", "client")).strip("_")[:40]
            filename = (f"{prefix}_Asistent_{nume_client}{'_FitGap' if optiuni['structura'] == 'fitgap' else ''}"
                        f"_{datetime.now().strftime('%Y%m%d_%H%M%S')}.docx")
            storage_path, docx_b64 = jobs.livreaza(job["job_id"], docx_path, tool=MODUL, filename=filename)
        finally:
            docx_path.unlink(missing_ok=True)
        s["minute"].append({"filename": filename, "storage_path": storage_path, "creat": ses.acum_iso(),
                            "optiuni": optiuni})
        ses.schimbat(s)
        await ses.salveaza(s, fortat=True)
        await asyncio.to_thread(ses.actualizeaza_index, s)
        return {"filename": filename, "docx_b64": docx_b64, "preview_html": preview, "storage_path": storage_path,
                "cost": ses.cost_public(s)}

    job = _porneste_job(background, user, lucrare)
    return job


@router.post("/sesiuni/{sid}/compara/semnat")
async def semneaza_compara(sid: str, req: FisierIn, user=Depends(cere)):
    s = await _ses(user, sid)
    if Path(_nume_sigur(req.filename)).suffix != ".docx":
        raise HTTPException(status_code=422, detail="Minuta din VTT trebuie să fie .docx")
    return await asyncio.to_thread(depozit.url_incarcare, f"{depozit.cale_sesiune(s['email'], sid)}/compara/minuta-vtt.docx")


@router.post("/sesiuni/{sid}/compara")
async def compara(sid: str, background: BackgroundTasks, user=Depends(cere)):
    s = await _ses(user, sid)
    if not s.get("minute"):
        raise HTTPException(status_code=409, detail="Generează întâi minuta din Asistent.")

    async def lucrare() -> dict:
        import tempfile
        from storage import download_document
        noua = await asyncio.to_thread(download_document, s["minute"][-1]["storage_path"])
        try:
            text_asistent = await asyncio.to_thread(gen_minuta.text_docx, noua)
        finally:
            noua.unlink(missing_ok=True)
        date = await asyncio.to_thread(depozit.citeste_bytes,
                                       f"{depozit.cale_sesiune(s['email'], sid)}/compara/minuta-vtt.docx")
        if not date:
            raise ValueError("Minuta din VTT nu s-a încărcat.")
        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as f:
            f.write(date)
            cale = Path(f.name)
        try:
            text_vtt = await asyncio.to_thread(gen_minuta.text_docx, cale)
        finally:
            cale.unlink(missing_ok=True)
        with _numara_in(s):
            rezultat = await ai.compara_minutele(s, text_asistent[:120_000], text_vtt[:120_000])
        s["comparatie"] = {**rezultat, "creat": ses.acum_iso(), "minuta": s["minute"][-1]["filename"]}
        ses.schimbat(s)
        await ses.salveaza(s, fortat=True)
        return {"comparatie": s["comparatie"]}

    return _porneste_job(background, user, lucrare)


# ── manualele (administrator) ───────────────────────────────────────────────

@router.post("/manuale/semnat")
async def semneaza_manual(req: FisierIn, user=Depends(cere)):
    if _email(user) not in acces.admin_emails():
        raise HTTPException(status_code=403, detail="Doar administratorii încarcă manualele.")
    nume = _nume_sigur(req.filename)
    if Path(nume).suffix != ".docx" or not manuale.cheie_din_nume(nume):
        raise HTTPException(status_code=422, detail=f"„{req.filename}” nu pare unul dintre manualele CORE (.docx).")
    return await asyncio.to_thread(depozit.url_incarcare, f"{manuale.DOSAR}/incarcare/{nume}")


class ManualIn(BaseModel):
    filename: str


@router.post("/manuale")
async def incarca_manual(req: ManualIn, background: BackgroundTasks, user=Depends(cere)):
    if _email(user) not in acces.admin_emails():
        raise HTTPException(status_code=403, detail="Doar administratorii încarcă manualele.")
    nume = _nume_sigur(req.filename)
    cheie = manuale.cheie_din_nume(nume)
    if not cheie:
        raise HTTPException(status_code=422, detail="Manual necunoscut")

    async def lucrare() -> dict:
        import tempfile
        cale_storage = f"{manuale.DOSAR}/incarcare/{nume}"
        date = await asyncio.to_thread(depozit.citeste_bytes, cale_storage)
        if not date:
            raise ValueError("Manualul nu s-a încărcat în Storage.")
        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as f:
            f.write(date)
            cale = Path(f.name)
        del date
        try:
            text = await asyncio.to_thread(manuale.extrage_text_docx, cale)
        finally:
            cale.unlink(missing_ok=True)
        await asyncio.to_thread(manuale.salveaza, cheie, text)
        await asyncio.to_thread(depozit.sterge, [cale_storage])
        return {"cheie": cheie, "modul": manuale.MODULE[cheie], "cuvinte": len(text.split())}

    return _porneste_job(background, user, lucrare)
