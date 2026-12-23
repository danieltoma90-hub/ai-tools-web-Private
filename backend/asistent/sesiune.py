# -*- coding: utf-8 -*-
"""Ședința Asistentului de minută: starea ei, salvarea și evenimentele venite din pagină.

O ședință stă în memorie cât e folosită (un singur proces uvicorn) și se scrie în bucketul
`asistent` la cel mult 30 de secunde după o schimbare, plus imediat la momentele importante
(pornire, încheiere, rezultat final). După o repornire a serverului se reîncarcă din Storage,
iar pagina retrimite frazele pe care serverul nu le mai are (`ack`).

Totul e un dict serializabil, cu un contor `ver`: fiecare obiect schimbat (card, răspuns,
vorbitor) primește versiunea curentă, iar pagina cere doar ce e mai nou decât a văzut.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import unicodedata
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any

from asistent import depozit
from asistent import transcriere as tr

logger = logging.getLogger(__name__)

MODELE = {"claude-opus-5-5": "Claude Opus 5.5", "claude-fable-5-2": "Claude Fable 5.2"}
LIMBI = ("tr", "en", "ro")
SALVARE_LA_S = 30
MAX_SEGMENTE_LOT = 400
MAX_TEXT_SEGMENT = 4000


def acum_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", tr.fara_diacritice(text)).strip("-")[:48] or "partener"


def setari_implicite() -> dict:
    return {
        "limba_start": "tr", "traducere": "ro", "limba_intrebari": "en",
        "model_live": "claude-opus-5-5", "model_doc": "claude-opus-5-5",
        "manuale": False, "module_manuale": [], "verificare_sens": True, "sugestii_agenda": True,
        "limita_usd": 15.0, "participanti": [], "glosar": [], "domeniu": "",
        "surse": {"microfon": True, "online": True},
        # oprit = doar transcriere și traducere (fără apeluri Claude în ședință)
        "asistent_activ": True,
        # detecția sfârșitului de frază la Soniox: text final mai repede, vorbitori separați mai slab
        "detectie_final_fraza": False,
    }


def curata_setari(setari: dict | None, baza: dict | None = None) -> dict:
    """Setările primite din pagină, peste cele existente, cu valorile validate."""
    # setările noi apar și la ședințele create înainte de ele
    rez = {**setari_implicite(), **(baza or {})}
    for k, v in (setari or {}).items():
        if k in rez:
            rez[k] = v
    if rez["limba_start"] not in LIMBI:
        rez["limba_start"] = "tr"
    if rez["traducere"] not in LIMBI + ("",):
        rez["traducere"] = ""
    if rez["limba_intrebari"] not in LIMBI:
        rez["limba_intrebari"] = "en"
    for k in ("model_live", "model_doc"):
        if rez[k] not in MODELE:
            rez[k] = "claude-opus-5-5"
    try:
        rez["limita_usd"] = max(0.0, min(500.0, float(rez["limita_usd"] or 0)))
    except (TypeError, ValueError):
        rez["limita_usd"] = 15.0
    rez["glosar"] = [str(t).strip()[:80] for t in (rez["glosar"] or []) if str(t).strip()][:400]
    rez["participanti"] = [
        {"nume": str(p.get("nume", "")).strip()[:80], "org": str(p.get("org", "")).strip()[:80],
         "rol": str(p.get("rol", "")).strip()[:120]}
        for p in (rez["participanti"] or []) if isinstance(p, dict) and str(p.get("nume", "")).strip()
    ][:60]
    rez["module_manuale"] = [str(m) for m in (rez["module_manuale"] or [])][:10]
    for k in ("asistent_activ", "detectie_final_fraza", "manuale", "verificare_sens", "sugestii_agenda"):
        rez[k] = bool(rez[k])
    return rez


def agenda_din(titluri: list) -> list[dict]:
    agenda = []
    for i, t in enumerate(titluri or []):
        if isinstance(t, dict):
            titlu, motiv, ident = str(t.get("titlu", "")).strip(), str(t.get("motiv", "")), t.get("id")
        else:
            titlu, motiv, ident = str(t).strip(), "", None
        if titlu:
            agenda.append({"id": ident or f"t{i + 1}", "titlu": titlu[:160], "stare": "nou",
                           "motiv": motiv[:300], "adaugat_in_sedinta": False})
    return agenda


def noua(email: str, partener: dict, subiect: str, setari: dict | None = None,
         agenda: list | None = None, context: list | None = None) -> dict:
    return {
        "id": datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6],
        "email": email.lower(), "creat": acum_iso(), "actualizat": acum_iso(),
        "stare": "pregatire", "sursa": "live", "ver": 1,
        "partener": partener, "subiect": (subiect or "").strip()[:200],
        "setari": curata_setari(setari), "agenda": agenda_din(agenda or []), "treceri": [],
        "context": {"documente": list(context or [])},
        "acord": None, "durata_ms": 0,
        "vorbitori": {}, "evenimente": [], "momente": [], "pentru_minuta": [],
        "carduri": [], "discutie": [], "sugestie_subiect": None,
        "scanare": {"ultima_ms": 0, "cuvinte": 0, "n": 0, "eroare": "", "subiect_schimbat": False,
                    "oprita_limita": False, "blocuri": []},
        "cost": {"claude_usd": 0.0, "apeluri": 0, "intrare": 0, "iesire": 0, "cache_citit": 0,
                 "cache_scris": 0, "soniox_live_s": 0.0, "soniox_traducere_s": 0.0,
                 "soniox_asincron_s": 0.0},
        "audio": {"rulari": []},
        "final": {"stare": "", "eroare": "", "avertizari": []},
        "minute": [], "comparatie": None, "corecturi": [],
    }


# ── registrul din memorie ───────────────────────────────────────────────────

_sesiuni: dict[str, dict] = {}
_segmente: dict[str, list[dict]] = {}
_rt: dict[str, dict] = {}


def _runtime(sid: str) -> dict:
    return _rt.setdefault(sid, {"murdar": False, "seg_murdar": False, "salvat": 0.0, "scan": None,
                                "aplicate": deque(maxlen=2000), "context_text": None, "folosit": time.monotonic()})


def inregistreaza(s: dict, segmente: list[dict] | None = None) -> dict:
    _sesiuni[s["id"]] = s
    _segmente[s["id"]] = segmente if segmente is not None else _segmente.get(s["id"], [])
    _runtime(s["id"])
    return s


def segmente(s: dict) -> list[dict]:
    return _segmente.setdefault(s["id"], [])


def runtime(s: dict) -> dict:
    rt = _runtime(s["id"])
    rt["folosit"] = time.monotonic()
    return rt


# ── un singur înregistrator pe ședință ───────────────────────────────────────
# Fila care înregistrează își ține locul: îl ia la cheia Soniox, la continuare sau la preluare și îl
# reînnoiește la fiecare sincronizare (o dată la 10 s). O filă dispărută fără ciornă (închisă brusc,
# laptop oprit) îl pierde după MOTOR_S, iar ciorna și încheierea îl eliberează. Cât altă filă ține
# locul, o filă nu primește cheie Soniox, nu începe rulări de înregistrare și nu adaugă fraze: doar
# citește. O pagină fără id de filă (deschisă înainte de publicare) nu blochează și nu e blocată.
MOTOR_S = 25.0


def motor_altul(s: dict, fila: str) -> bool:
    """Altă filă (sau alt dispozitiv) înregistrează acum ședința."""
    m = runtime(s).get("motor")
    return bool(fila and m and m["fila"] != fila and m["pana"] > time.monotonic())


def ia_locul(s: dict, fila: str) -> None:
    if fila:
        runtime(s)["motor"] = {"fila": fila, "pana": time.monotonic() + MOTOR_S}


def elibereaza_locul(s: dict) -> None:
    runtime(s).pop("motor", None)


# „Preia înregistrarea aici”: fila care cere locul nu înregistrează peste cea care îl ține. Aceea află
# la următoarea sincronizare, își oprește sunetul, își urcă înregistrarea și își trimite ultimele
# fraze, apoi predă locul (preda_locul); ședința rămâne în curs, iar fila care a cerut o continuă.
# Cererea se reînnoiește cât fila așteaptă și expiră după PRELUARE_S.
PRELUARE_S = 20.0


def cere_preluarea(s: dict, fila: str) -> None:
    runtime(s)["preluare"] = {"fila": fila, "pana": time.monotonic() + PRELUARE_S}


def predare_ceruta(s: dict, fila: str) -> bool:
    """Altă filă a cerut locul pe care îl ține (sau îl poate lua) fila asta."""
    p = runtime(s).get("preluare")
    return bool(fila and p and p["fila"] != fila and p["pana"] > time.monotonic() and not motor_altul(s, fila))


def renunta_la_preluare(s: dict) -> None:
    runtime(s).pop("preluare", None)


def preda_locul(s: dict) -> None:
    """Fila care înregistra predă locul filei care l-a cerut; dacă cererea a expirat, îl lasă liber."""
    p = runtime(s).pop("preluare", None)
    elibereaza_locul(s)
    if p and p["pana"] > time.monotonic():
        ia_locul(s, p["fila"])


class SesiuneNegasita(Exception):
    pass


def in_memorie(sid: str | None = None) -> list[dict]:
    """Ședințele încărcate acum (toate, sau doar `sid`), fără verificarea proprietarului.
    O ședință live e mereu aici: pagina gazdei o sincronizează la 10 s."""
    if sid is not None:
        s = _sesiuni.get(sid)
        return [s] if s is not None else []
    return list(_sesiuni.values())


def _din_memorie(email: str, sid: str) -> dict | None:
    s = _sesiuni.get(sid)
    if s is not None and s["email"] == email.lower():
        runtime(s)
        return s
    return None


def incarca(email: str, sid: str) -> dict:
    """Ședința, din memorie sau din Storage. Ridică SesiuneNegasita dacă nu e a utilizatorului."""
    if not re.fullmatch(r"[0-9a-z-]{8,40}", sid or ""):
        raise SesiuneNegasita(sid)
    s = _din_memorie(email, sid)
    if s is not None:
        return s
    baza = depozit.cale_sesiune(email, sid)
    date = depozit.citeste_json(f"{baza}/sesiune.json")
    if not date or date.get("email") != email.lower():
        raise SesiuneNegasita(sid)
    seg = depozit.citeste_json(f"{baza}/segmente.json") or []
    inregistreaza(date, seg)
    rt = runtime(date)
    rt["salvat"] = time.monotonic()
    return date


async def obtine(email: str, sid: str) -> dict:
    s = _din_memorie(email, sid)
    if s is not None:
        return s
    return await asyncio.to_thread(incarca, email, sid)


def schimbat(s: dict, segmente_noi: bool = False) -> int:
    """Marchează schimbarea: crește versiunea și programează salvarea."""
    s["ver"] += 1
    s["actualizat"] = acum_iso()
    rt = runtime(s)
    rt["murdar"] = True
    if segmente_noi:
        rt["seg_murdar"] = True
    return s["ver"]


def _scrie(s: dict, seg: list[dict] | None) -> None:
    baza = depozit.cale_sesiune(s["email"], s["id"])
    depozit.scrie_json(f"{baza}/sesiune.json", s)
    if seg is not None:
        depozit.scrie_json(f"{baza}/segmente.json", seg)


async def salveaza(s: dict, fortat: bool = False) -> None:
    """Scrie ședința dacă s-a schimbat și au trecut cel puțin 30 s (sau imediat, cu `fortat`)."""
    rt = runtime(s)
    if not rt["murdar"] and not fortat:
        return
    if not fortat and time.monotonic() - rt["salvat"] < SALVARE_LA_S:
        return
    seg = list(segmente(s)) if (rt["seg_murdar"] or fortat) else None
    rt["murdar"] = rt["seg_murdar"] = False
    rt["salvat"] = time.monotonic()
    instantaneu = _copie(s)
    try:
        await asyncio.to_thread(_scrie, instantaneu, seg)
    except Exception as e:
        rt["murdar"] = True
        if seg is not None:
            rt["seg_murdar"] = True
        logger.warning("asistent: ședința %s nu s-a putut salva: %s", s["id"], e)


def _copie(s: dict) -> dict:
    import copy
    return copy.deepcopy(s)


def uita(sid: str) -> None:
    _sesiuni.pop(sid, None)
    _segmente.pop(sid, None)
    _rt.pop(sid, None)


# ── indexul ședințelor și partenerii ────────────────────────────────────────

def _cale_index(email: str) -> str:
    return f"{depozit.proprietar(email)}/sesiuni.json"


def _cale_parteneri(email: str) -> str:
    return f"{depozit.proprietar(email)}/parteneri.json"


def rezumat(s: dict) -> dict:
    return {
        "id": s["id"], "creat": s["creat"], "actualizat": s["actualizat"], "stare": s["stare"],
        "sursa": s["sursa"], "partener": s["partener"], "subiect": s["subiect"],
        "durata_ms": s.get("durata_ms", 0), "minute": len(s.get("minute") or []),
        "audio_bytes": sum(r.get("bytes", 0) for r in (s.get("audio") or {}).get("rulari", [])),
        "cost_usd": round((s.get("cost") or {}).get("claude_usd", 0) + cost_soniox(s), 2),
    }


def index(email: str) -> list[dict]:
    return depozit.citeste_json(_cale_index(email)) or []


def actualizeaza_index(s: dict, sters: bool = False) -> None:
    lista = [x for x in index(s["email"]) if x.get("id") != s["id"]]
    if not sters:
        lista.insert(0, rezumat(s))
    lista.sort(key=lambda x: x.get("creat", ""), reverse=True)
    depozit.scrie_json(_cale_index(s["email"]), lista[:500])


def parteneri(email: str) -> list[dict]:
    return depozit.citeste_json(_cale_parteneri(email)) or []


def adauga_partener(email: str, nume: str, tara: str = "", domeniu: str = "") -> dict:
    nume = " ".join((nume or "").split())[:120]
    if not nume:
        raise ValueError("Numele partenerului lipsește")
    lista = parteneri(email)
    pid = slug(nume)
    for p in lista:
        if p["id"] == pid:
            if tara and not p.get("tara"):
                p["tara"] = tara
            if domeniu:
                p["domeniu"] = domeniu
            depozit.scrie_json(_cale_parteneri(email), lista)
            return p
    p = {"id": pid, "nume": nume, "tara": (tara or "").strip()[:60], "domeniu": domeniu, "creat": acum_iso()}
    lista.append(p)
    lista.sort(key=lambda x: x["nume"].lower())
    depozit.scrie_json(_cale_parteneri(email), lista)
    return p


def partener(email: str, pid: str) -> dict | None:
    return next((p for p in parteneri(email) if p["id"] == pid), None)


def glosar_partener(email: str, pid: str) -> list[str]:
    return depozit.citeste_json(f"{depozit.cale_partener(email, pid)}/glosar.json") or []


def salveaza_glosar_partener(email: str, pid: str, termeni: list[str]) -> None:
    """Glosarul crește de la o ședință la alta: termenii noi se adaugă la cei vechi."""
    vechi = glosar_partener(email, pid)
    unit = list(dict.fromkeys([*vechi, *[t for t in termeni if t]]))[:600]
    if unit != vechi:
        depozit.scrie_json(f"{depozit.cale_partener(email, pid)}/glosar.json", unit)


# ── costul ──────────────────────────────────────────────────────────────────

def cost_soniox(s: dict) -> float:
    from asistent import soniox
    c = s.get("cost") or {}
    return (c.get("soniox_live_s", 0) * soniox.PRET_LIVE_ORA
            + c.get("soniox_traducere_s", 0) * soniox.PRET_TRADUCERE_ORA
            # fluxurile deschise pentru limbile invitaților: fiecare cu traducere
            + c.get("soniox_invitati_s", 0) * (soniox.PRET_LIVE_ORA + soniox.PRET_TRADUCERE_ORA)
            + c.get("soniox_asincron_s", 0) * soniox.PRET_ASINCRON_ORA) / 3600


def adauga_consum(s: dict, c) -> None:
    """Adună un contor `claude.Consum` la costul ședinței."""
    cost = s["cost"]
    cost["claude_usd"] = round(cost["claude_usd"] + c.cost_usd, 5)
    cost["apeluri"] += c.apeluri
    cost["intrare"] += c.intrare
    cost["iesire"] += c.iesire
    cost["cache_citit"] += c.cache_citit
    cost["cache_scris"] += c.cache_scris


def cost_public(s: dict) -> dict:
    c = s["cost"]
    soniox_usd = cost_soniox(s)
    return {"claude_usd": round(c["claude_usd"], 3), "soniox_usd": round(soniox_usd, 3),
            "total_usd": round(c["claude_usd"] + soniox_usd, 3), "apeluri": c["apeluri"],
            "limita_usd": s["setari"]["limita_usd"], "oprit": s["scanare"].get("oprita_limita", False)}


def peste_limita(s: dict) -> bool:
    limita = s["setari"].get("limita_usd") or 0
    return bool(limita) and s["cost"]["claude_usd"] >= limita


# ── vorbitorii ──────────────────────────────────────────────────────────────

def vorbitor(s: dict, cod: str) -> dict:
    v = s["vorbitori"].get(cod)
    if v is None:
        v = {"cod": cod, "nume": "", "cum": "", "org": "", "sugestie": None, "unit_cu": None,
             "unit_auto": False, "unire_propusa": None, "ver": s["ver"]}
        s["vorbitori"][cod] = v
    return v


def nume_coduri(s: dict) -> dict[str, str]:
    """Cod → nume, cu codurile unite trimise la numele celui cu care s-au unit."""
    nume = {c: v.get("nume", "") for c, v in s["vorbitori"].items()}
    for c, v in s["vorbitori"].items():
        if v.get("unit_cu"):
            nume[c] = nume.get(v["unit_cu"], "") or nume.get(c, "")
    return {c: n for c, n in nume.items() if n}


def cod_efectiv(s: dict, cod: str) -> str:
    v = s["vorbitori"].get(cod)
    return v["unit_cu"] if v and v.get("unit_cu") else cod


def vorbitori_publici(s: dict, seg: list[dict] | None = None) -> list[dict]:
    st = tr.statistici_vorbitori(seg if seg is not None else segmente(s))
    lista = []
    for cod, v in s["vorbitori"].items():
        d = st.get(cod, {"n": 0, "prima_ms": 0, "sursa": ""})
        lista.append({"unit_auto": False, **v, "n": d["n"], "prima_ms": d["prima_ms"], "sursa": d["sursa"]})
    lista.sort(key=lambda v: int(v["cod"][1:]) if v["cod"][1:].isdigit() else 999)
    return lista


# ── lotul venit din pagină ──────────────────────────────────────────────────

def _segment_curat(x: dict) -> dict | None:
    try:
        seg = {
            "n": int(x["n"]), "v": str(x.get("v") or "V?")[:8],
            "start": int(x.get("start") or 0), "end": int(x.get("end") or 0),
            "limba": str(x.get("limba") or "")[:5], "text": str(x.get("text") or "")[:MAX_TEXT_SEGMENT],
            "trad": str(x.get("trad") or "")[:MAX_TEXT_SEGMENT], "sursa": str(x.get("sursa") or "")[:10],
            "subiect": str(x.get("subiect") or "")[:20],
            "nesigure": [[int(a), int(b), float(c)] for a, b, c in (x.get("nesigure") or [])][:100],
        }
    except (KeyError, TypeError, ValueError):
        return None
    return seg if seg["text"].strip() else None


def ack(s: dict) -> int:
    seg = segmente(s)
    return seg[-1]["n"] if seg else 0


def adauga_segmente(s: dict, lot: list[dict]) -> int:
    """Adaugă frazele în ordine, fără goluri și fără dubluri; întoarce ultimul `n` păstrat.

    O frază cu `n` mai mare decât ultimul + 1 înseamnă că serverul a pierdut ceva (a repornit
    înainte să salveze): lotul se oprește acolo, iar pagina retrimite de la `ack` + 1.
    """
    seg = segmente(s)
    ultim = ack(s)
    noi = 0
    for x in sorted((y for y in lot[:MAX_SEGMENTE_LOT] if isinstance(y, dict)), key=lambda y: int(y.get("n", 0) or 0)):
        curat = _segment_curat(x)
        if curat is None:
            if int(x.get("n", 0) or 0) == ultim + 1:
                ultim += 1  # o frază goală nu blochează restul
            continue
        if curat["n"] <= ultim:
            continue
        if curat["n"] != ultim + 1:
            break
        seg.append(curat)
        vorbitor(s, curat["v"])
        ultim = curat["n"]
        s["durata_ms"] = max(s.get("durata_ms", 0), curat["end"])
        noi += 1
    if noi:
        schimbat(s, segmente_noi=True)
    return ultim


def _id() -> str:
    return uuid.uuid4().hex[:10]


def _eveniment_transcriere(s: dict, text: str, ms: int) -> None:
    """O linie pentru asistent, la coada transcrierii (numele, subiectele, unirile)."""
    s["evenimente"].append({"ms": ms, "dupa_n": ack(s), "text": text})


# ── ciorna: ședința oprită pentru moment ────────────────────────────────────

IN_SEDINTA = ("live", "ciorna")


def in_sedinta(s: dict) -> bool:
    """Ședința e încă la pasul „În ședință”: în curs sau oprită pentru moment (ciornă)."""
    return s["stare"] in IN_SEDINTA


def opreste_pentru_moment(s: dict, timp_ms: int) -> None:
    """La o pauză lungă: sunetul, fluxurile Soniox și înregistrarea se opresc pe laptopul gazdei, iar
    ședința rămâne ciornă, de unde se continuă mai târziu. Ceasul ședinței stă pe loc între timp."""
    s["durata_ms"] = max(s.get("durata_ms", 0), int(timp_ms or 0))
    s["stare"] = "ciorna"
    _eveniment_transcriere(s, f"— Oprire pentru moment la {tr.hms(s['durata_ms'])} —", s["durata_ms"])
    schimbat(s)


def continua(s: dict) -> None:
    """Ciorna devine iar ședință live, cu ceasul de unde a rămas."""
    s["stare"] = "live"
    _eveniment_transcriere(s, f"— Continuare după oprire, de la {tr.hms(s['durata_ms'])} —", s["durata_ms"])
    schimbat(s)


def treci_la_subiect(s: dict, sid_subiect: str, ms: int, schimbare: bool = True) -> bool:
    """Subiectul curent din agendă. `schimbare=False` pentru primul subiect, setat la pornire:
    acela nu e o trecere în discuție și nu grăbește scanarea."""
    gasit = next((t for t in s["agenda"] if t["id"] == sid_subiect), None)
    if gasit is None:
        return False
    for t in s["agenda"]:
        if t["stare"] == "curent" and t["id"] != sid_subiect:
            t["stare"] = "discutat"
    gasit["stare"] = "curent"
    s["treceri"].append({"subiect": sid_subiect, "ms": ms})
    s["scanare"]["subiect_schimbat"] = schimbare
    s["sugestie_subiect"] = None
    _eveniment_transcriere(s, f"— Subiect: {gasit['titlu']}, de la {tr.hms(ms)} —", ms)
    return True


def aplica_evenimente(s: dict, evenimente: list[dict]) -> None:
    """Schimbările făcute în pagină: subiectul curent, agenda, numele, unirile, momentele,
    lista „Pentru minută”, cardurile ignorate, setările. Fiecare se aplică o singură dată."""
    rt = runtime(s)
    for ev in evenimente or []:
        if not isinstance(ev, dict):
            continue
        eid = str(ev.get("id") or "")
        if eid and eid in rt["aplicate"]:
            continue
        if eid:
            rt["aplicate"].append(eid)
        try:
            _aplica(s, ev)
        except Exception as e:  # un eveniment stricat nu oprește lotul
            logger.warning("asistent: eveniment ignorat %s: %s", ev.get("tip"), e)
    if evenimente:
        schimbat(s)


def _aplica(s: dict, ev: dict) -> None:
    tip = ev.get("tip")
    ms = int(ev.get("ms") or s.get("durata_ms") or 0)
    if tip == "subiect":
        treci_la_subiect(s, str(ev.get("subiect")), ms)
    elif tip == "agenda":
        vechi = {t["id"]: t for t in s["agenda"]}
        noua_agenda = []
        for i, t in enumerate(ev.get("agenda") or []):
            if not isinstance(t, dict) or not str(t.get("titlu", "")).strip():
                continue
            tid = str(t.get("id") or f"n{_id()}")
            baza = vechi.get(tid, {"id": tid, "stare": "nou", "motiv": "",
                                   "adaugat_in_sedinta": in_sedinta(s)})
            if baza.get("titlu") and baza["titlu"] != t["titlu"].strip() and in_sedinta(s):
                _eveniment_transcriere(s, f"— Subiectul „{baza['titlu']}” se numește acum „{t['titlu'].strip()}” —", ms)
            baza["titlu"] = str(t["titlu"]).strip()[:160]
            noua_agenda.append(baza)
        # subiectele discutate nu se pot scoate: au deja ore în transcriere
        for t in s["agenda"]:
            if t["stare"] != "nou" and t["id"] not in {x["id"] for x in noua_agenda}:
                noua_agenda.append(t)
        s["agenda"] = noua_agenda
        if ev.get("treci_la"):
            treci_la_subiect(s, str(ev["treci_la"]), ms)
    elif tip == "nume":
        v = vorbitor(s, str(ev.get("cod")))
        v["nume"] = str(ev.get("nume") or "").strip()[:80]
        v["cum"] = str(ev.get("cum") or "")[:120]
        v["org"] = str(ev.get("org") or v.get("org") or "")[:80]
        v["sugestie"] = None
        v["ver"] = s["ver"] + 1
        if v["nume"]:
            _eveniment_transcriere(s, f"— {v['cod']} este {v['nume']} ({v['cum'] or 'numit de utilizator'}) —", ms)
    elif tip == "sugestie_respinsa":
        v = vorbitor(s, str(ev.get("cod")))
        v["sugestie"] = None
        v["ver"] = s["ver"] + 1
    elif tip == "uneste":
        v = vorbitor(s, str(ev.get("cod")))
        tinta = str(ev.get("in"))
        if tinta != v["cod"]:
            # „auto”: pagina a recunoscut după voce, după o continuare, un vorbitor vechi sub un cod nou
            auto = ev.get("auto") is True
            v["unit_cu"], v["unit_auto"], v["unire_propusa"], v["ver"] = tinta, auto, None, s["ver"] + 1
            cum = " (recunoscut după voce)" if auto else ""
            _eveniment_transcriere(s, f"— {v['cod']} și {tinta} sunt aceeași persoană{cum} —", ms)
    elif tip == "separa":
        v = vorbitor(s, str(ev.get("cod")))
        v["unit_cu"], v["unit_auto"], v["unire_propusa"], v["ver"] = None, False, None, s["ver"] + 1
    elif tip == "moment":
        s["momente"].append({"id": str(ev.get("id") or _id()), "ms": ms, "nota": str(ev.get("nota") or "")[:300]})
        s["pentru_minuta"].append({"id": _id(), "tip": "moment", "ms": ms, "sursa": "utilizator",
                                   "text": str(ev.get("nota") or "Moment marcat")[:500], "ver": s["ver"] + 1})
    elif tip == "minuta_adauga":
        it = ev.get("item") or {}
        s["pentru_minuta"].append({
            "id": str(it.get("id") or _id()), "tip": it.get("tip") if it.get("tip") in ("decizie", "actiune", "deschis", "moment") else "deschis",
            "text": str(it.get("text") or "")[:1000], "ms": int(it.get("ms") or ms),
            "sursa": str(it.get("sursa") or "utilizator")[:20], "ver": s["ver"] + 1})
    elif tip == "minuta_modifica":
        for it in s["pentru_minuta"]:
            if it["id"] == ev.get("item_id"):
                if ev.get("text") is not None:
                    it["text"] = str(ev["text"])[:1000]
                if ev.get("tip_item") in ("decizie", "actiune", "deschis", "moment"):
                    it["tip"] = ev["tip_item"]
                it["ver"] = s["ver"] + 1
    elif tip == "minuta_sterge":
        s["pentru_minuta"] = [it for it in s["pentru_minuta"] if it["id"] != ev.get("item_id")]
    elif tip == "card":
        for c in s["carduri"]:
            if c["id"] == ev.get("card"):
                c["stare"] = ev.get("actiune") if ev.get("actiune") in ("ignorat", "notat", "folosit") else c.get("stare", "")
                c["ver"] = s["ver"] + 1
    elif tip == "sugestie_subiect":
        s["sugestie_subiect"] = None
    elif tip == "limba":
        s["evenimente"].append({"ms": ms, "dupa_n": ack(s), "text": f"— Limba transcrierii: {ev.get('limba')} —"})
    elif tip == "setari":
        permise = {"sugestii_agenda", "traducere", "limita_usd", "limba_intrebari", "manuale", "module_manuale",
                   "asistent_activ"}
        s["setari"] = curata_setari({k: v for k, v in (ev.get("setari") or {}).items() if k in permise}, s["setari"])
        if not peste_limita(s):
            s["scanare"]["oprita_limita"] = False
    elif tip == "traducere":
        # traducerea sosită după ce fraza a plecat la server (Soniox o trimite pe bucăți, după vorbire)
        n = int(ev.get("n") or 0)
        seg = next((x for x in reversed(segmente(s)) if x["n"] == n), None)
        if seg is not None:
            seg["trad"] = str(ev.get("trad") or "")[:MAX_TEXT_SEGMENT]
            runtime(s)["seg_murdar"] = True
    elif tip in ("pauza", "reluare"):
        s["evenimente"].append({"ms": ms, "dupa_n": ack(s), "text": f"— {'Pauză' if tip == 'pauza' else 'Reluare'} la {tr.hms(ms)} —"})


def raspuns_live(s: dict, ver_client: int) -> dict:
    """Ce s-a schimbat de la versiunea văzută de pagină."""
    rt = runtime(s)
    vorb_noi = any(v.get("ver", 0) > ver_client for v in s["vorbitori"].values())
    return {
        "ack": ack(s),
        "ver": s["ver"],
        "carduri": [c for c in s["carduri"] if c.get("ver", 0) > ver_client],
        "discutie": [d for d in s["discutie"] if d.get("ver", 0) > ver_client],
        "pentru_minuta": s["pentru_minuta"] if any(i.get("ver", 0) > ver_client for i in s["pentru_minuta"]) else None,
        "vorbitori": vorbitori_publici(s) if vorb_noi else None,
        "agenda": s["agenda"],
        "sugestie_subiect": s.get("sugestie_subiect"),
        "scanare": {
            "in_curs": bool(rt.get("scan") and not rt["scan"].done()),
            "ultima_ms": s["scanare"]["ultima_ms"], "n": s["scanare"]["n"],
            "eroare": s["scanare"].get("eroare", ""),
        },
        "cost": cost_public(s),
    }


def public(s: dict) -> dict:
    """Ședința întreagă pentru pagină (reluare sau „După ședință”)."""
    return {**s, "segmente": segmente(s), "vorbitori_lista": vorbitori_publici(s), "cost_public": cost_public(s),
            "scanare": {k: v for k, v in s["scanare"].items() if k != "blocuri"}}
