# -*- coding: utf-8 -*-
"""Invitații unei ședințe live: intră cu linkul ședinței, fără cont, și văd doar traducerea, fiecare în
limba lui.

Gazda (modulul Asistent Minută) deschide linkul din pagina ședinței. Cine îl are intră cu un nume
(opțional) și își alege limba. Linkul ține cât ține ședința: „Link nou” îl schimbă (cei intrați cu cel
vechi ies), „Oprește” îl închide, iar la încheierea ședinței dispare. Codul linkului se salvează cu
ședința, ca invitații să poată reintra după o repornire a serverului; despre invitați nu se salvează
nimic: numele, limba și prezența lor stau doar în memorie și se șterg la încheiere.

Laptopul gazdei deschide câte un flux Soniox pentru fiecare limbă cerută de invitați (limba gazdei se
împarte cu fluxul ei) și trimite aici frazele fiecărei limbi imediat ce se schimbă ceva (și, ca semn de
viață, la ~1 s). Citirea invitatului așteaptă aici până apare ceva nou pentru el (`asteapta`) și pleacă
înapoi imediat ce gazda trimite: textul ajunge la invitat la o fracțiune de secundă după gazdă, nu la
citirea următoare. Paginile de dinainte citesc tot la ~1 s și primesc răspunsul pe loc.
Un invitat poate urmări două limbi deodată, în două coloane: fiecare coloană citește limba ei cu
același bilet, iar costul rămâne pe limbă, nu pe om.
Ambele drumuri merg direct la backend, cu un bilet semnat, nu prin proxy-ul Vercel: o ședință de 6 ore
cu 4 invitați ar trece altfel peste 100.000 de cereri prin el, aproape o zecime din cota lunară.

Frazele invitaților stau doar în memorie: nu se salvează și nu intră în minută. Fiecare invitat vede
textul de când a intrat pe limba lui. După încheiere, firul se golește.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import datetime, timezone

from asistent.sesiune import in_sedinta

LIMBI = ("tr", "en", "ro")
MAX_COLOANE = 2  # pagina invitatului arată una sau două limbi deodată
MAX_INVITATI = 20  # conectați în același timp
MAX_INTRARI = 3 * MAX_INVITATI  # cu tot cu cei plecați de curând
MAX_NUME = 40
PREZENT_S = 30  # invitatul e „conectat” dacă a citit în ultimele 30 s
GAZDA_TACUTA_S = 20  # gazda „transmite” dacă a trimis în ultimele 20 s
# Biletul ține 10 minute; următorul se cere tot cu linkul, care se verifică din nou (un link schimbat
# sau oprit îi scoate pe toți cei intrați cu el, chiar de la citirea următoare).
BILET_S = 10 * 60
UITA_INVITAT_S = BILET_S  # cine n-a mai citit de atâta timp iese din lista gazdei
MAX_LINII = 4000  # pe limbă: o ședință de 6 ore are câteva mii de fraze
MAX_LINII_LOT = 300
MAX_TEXT = 4000
UITA_DUPA_S = 2 * 3600  # un fir fără nicio activitate atâta timp iese din memorie
MAX_ASTEPTARE_S = 25.0  # o citire stă pe server cel mult atât (pagina cere 20 s); sub PREZENT_S, pentru
# că prezența invitatului o scrie citirea când pleacă, nu când se întoarce
VERIFICA_LA_S = 1.0  # ce nu trece prin fir (ședința oprită, gazda tăcută) se verifică din nou la atât

LINK_NEVALABIL = "Linkul nu mai e valabil. Cere-i gazdei unul nou."
SCOS = "Gazda te-a scos din ședință."
_ID = re.compile(r"[A-Za-z0-9_-]{8,24}")
# Biletele se semnează cu o cheie a procesului. La o repornire a serverului expiră toate, iar
# paginile intră din nou cu linkul (gazda: prin proxy, unde e autentificată).
_secret = secrets.token_bytes(32)
_fire: dict[str, dict] = {}
# Pe ședință, evenimentul pe care îl așteaptă citirile invitaților; gazda care trimite ceva nou îl
# declanșează și îl scoate, iar citirea următoare își face altul.
_semnale: dict[str, asyncio.Event] = {}


def _acum() -> float:
    return time.monotonic()


class EroareInvitat(ValueError):
    def __init__(self, mesaj: str, cod: int = 403):
        super().__init__(mesaj)
        self.cod = cod


class BiletInvalid(Exception):
    pass


def titlu(s: dict) -> str:
    return " — ".join(x for x in ((s.get("partener") or {}).get("nume"), s.get("subiect")) if x)


def incheiata(s: dict) -> bool:
    return s["stare"] in ("procesare", "finala")


def in_curs(s: dict) -> bool:
    """Live sau oprită pentru moment (ciornă): linkul rămâne bun peste o pauză lungă, iar invitații
    văd între timp că ședința nu transmite."""
    return in_sedinta(s)


# ── linkul ședinței (se salvează cu ea) ─────────────────────────────────────

def amprenta(cod: str) -> str:
    """Ce poartă biletul despre link: biletele unui link schimbat sau oprit nu mai sunt bune."""
    return hashlib.sha256(cod.encode()).hexdigest()[:16]


def _goleste_invitatii(sid: str) -> None:
    f = _fire.get(sid)
    if f:
        f["prezenta"].clear()
        f["scosi"].clear()
    _semnaleaza(sid)  # cei care așteaptă cu linkul vechi află pe loc


def link_nou(s: dict) -> dict:
    """Deschide linkul sau îl schimbă: cei intrați cu cel vechi ies la citirea următoare."""
    if not in_curs(s):
        raise EroareInvitat("Linkul se deschide doar cât ședința e în curs.", 409)
    s["link"] = {"cod": secrets.token_urlsafe(18), "creat": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    s.pop("invitati", None)  # lista de emailuri a versiunii cu conturi
    _goleste_invitatii(s["id"])
    return s["link"]


def opreste_link(s: dict) -> None:
    s["link"] = None
    s.pop("invitati", None)
    _goleste_invitatii(s["id"])


def verifica_link(s: dict, cod: str) -> None:
    if incheiata(s):
        raise EroareInvitat("Ședința s-a încheiat.", 410)
    link = s.get("link")
    if not in_curs(s) or not link or not hmac.compare_digest(link["cod"].encode(), (cod or "").encode()):
        raise EroareInvitat(LINK_NEVALABIL, 403)


def _nume(x) -> str:
    curat = "".join(ch if ch.isprintable() else " " for ch in str(x or ""))
    return " ".join(curat.split())[:MAX_NUME].strip()


def _intrare_noua(f: dict, id_: str, t: float) -> dict:
    f["nr"] += 1
    p = f["prezenta"][id_] = {"nume": f"Invitat {f['nr']}", "limba": "", "limbi": [], "ultim": t, "intrare": {}}
    return p


def intra(s: dict, cod: str, id_cerut: str = "", nume: str = "") -> dict:
    """Invitatul intră (sau își reînnoiește biletul) cu linkul. `id_cerut` e cel primit la intrarea
    dinainte: îl păstrează în lista gazdei și pe firul văzut până atunci."""
    verifica_link(s, cod)
    t = _acum()
    f = _fir(s["id"])
    f["atins"] = t
    id_ = id_cerut if _ID.fullmatch(id_cerut or "") else ""
    if id_ in f["scosi"]:
        raise EroareInvitat(SCOS, 403)
    prezenta = f["prezenta"]
    for x in [x for x, p in prezenta.items() if t - p["ultim"] > UITA_INVITAT_S]:
        del prezenta[x]
    p = prezenta.get(id_) if id_ else None
    if p is None:
        if sum(1 for p in prezenta.values() if t - p["ultim"] <= PREZENT_S) >= MAX_INVITATI:
            raise EroareInvitat(f"Sala e plină: cel mult {MAX_INVITATI} de invitați urmăresc traducerea.", 429)
        if len(prezenta) >= MAX_INTRARI:
            del prezenta[min(prezenta, key=lambda x: prezenta[x]["ultim"])]
        id_ = id_ or secrets.token_urlsafe(9)
        p = _intrare_noua(f, id_, t)
    p["ultim"] = t
    nume = _nume(nume)
    if nume:
        p["nume"] = nume
    return {"bilet": bilet(s["id"], id_, "invitat", amprenta(cod)), "id": id_, "nume": p["nume"],
            "titlu": titlu(s), "expira_s": BILET_S}


def verifica_intrarea(s: dict, date: dict) -> None:
    """Biletul unui invitat e bun doar cu linkul de acum și cât timp gazda nu l-a scos."""
    link = s.get("link")
    if not link or date.get("l") != amprenta(link["cod"]):
        raise EroareInvitat(LINK_NEVALABIL, 403)
    if date.get("i") in _fir(s["id"])["scosi"]:
        raise EroareInvitat(SCOS, 403)


def scoate(s: dict, id_: str) -> None:
    """Cel scos nu mai citește cu biletul lui și nu mai intră cu el; linkul îl lasă totuși să revină ca
    invitat nou (fără cont nu există o identitate). Oprirea sigură e „Link nou”."""
    f = _fir(s["id"])
    f["scosi"].add(id_)
    f["prezenta"].pop(id_, None)
    _semnaleaza(s["id"])


# ── biletele ────────────────────────────────────────────────────────────────

def _b64(date: bytes) -> str:
    return base64.urlsafe_b64encode(date).rstrip(b"=").decode()


def _semn(corp: str) -> str:
    return _b64(hmac.new(_secret, corp.encode(), hashlib.sha256).digest())


def bilet(sid: str, cine: str, rol: str, link: str = "") -> str:
    """Bilet de 10 minute pentru firul unei ședințe: `gazda` scrie, `invitat` citește. `cine` e emailul
    gazdei sau id-ul invitatului; `link`, amprenta linkului cu care a intrat invitatul."""
    date = {"s": sid, "i": cine, "r": rol, "x": _acum() + BILET_S}
    if link:
        date["l"] = link
    corp = _b64(json.dumps(date, separators=(",", ":")).encode())
    return f"{corp}.{_semn(corp)}"


def verifica_bilet(b: str, sid: str) -> dict:
    """Conținutul biletului ({s, i, r, x, l}); ridică BiletInvalid dacă nu e bun pentru ședință."""
    try:
        corp, semn = (b or "").split(".", 1)
        if not hmac.compare_digest(semn, _semn(corp)):
            raise ValueError("semnătură")
        date = json.loads(base64.urlsafe_b64decode(corp + "=" * (-len(corp) % 4)))
    except Exception:
        raise BiletInvalid("Biletul nu e valid. Reîncarcă pagina.")
    if date.get("s") != sid:
        raise BiletInvalid("Biletul e pentru altă ședință.")
    if float(date.get("x") or 0) < _acum():
        raise BiletInvalid("Biletul a expirat. Reîncarcă pagina.")
    return date


# ── firul de fraze pe limbi (în memorie) ────────────────────────────────────

def _fir(sid: str) -> dict:
    f = _fire.get(sid)
    if f is None:
        f = {"limbi": {}, "active": [], "stare": "live", "ultim_gazda": None, "prezenta": {}, "scosi": set(),
             "nr": 0, "atins": _acum()}
        _fire[sid] = f
    return f


def _fir_limba(f: dict, limba: str) -> dict:
    # `ver` numără frazele schimbate (citirea ia ce e după `dupa`); `sch` numără orice schimbare a
    # limbii, cu tot cu fraza deschisă (intră în amprenta citirii)
    return f["limbi"].setdefault(limba, {"linii": {}, "deschis": None, "ver": 0, "sch": 0, "max_k": 0})


def _text(x, n: int = MAX_TEXT) -> str:
    return str(x or "")[:n]


def _linie(x) -> dict | None:
    if not isinstance(x, dict):
        return None
    try:
        k, ms = int(x.get("k")), int(x.get("ms") or 0)
    except (TypeError, ValueError):
        return None
    if k < 1:
        return None
    return {"k": k, "text": _text(x.get("text")), "trad": _text(x.get("trad")),
            "limba": _text(x.get("limba"), 5), "ms": max(0, ms)}


def _deschis(x) -> dict | None:
    if not isinstance(x, dict) or not (x.get("text") or x.get("trad")):
        return None
    return {"text": _text(x.get("text")), "trad": _text(x.get("trad")), "limba": _text(x.get("limba"), 5)}


def _uita_vechi(t: float) -> None:
    for sid in [sid for sid, f in _fire.items() if t - f["atins"] > UITA_DUPA_S]:
        del _fire[sid]
        _semnaleaza(sid)


def coloane(limba: str, trimise: str = "") -> list[str]:
    """Limbile pe care le arată acum pagina invitatului, în ordinea coloanelor (`trimise`, ca „tr,en”).
    Limba citită intră mereu; o pagină veche, care nu trimite nimic, arată doar limba citită."""
    alese = list(dict.fromkeys(x for x in (trimise or "")[:64].split(",") if x in LIMBI))[:MAX_COLOANE]
    return alese if limba in alese else [limba, *alese][:MAX_COLOANE]


def cerute(s: dict) -> list[str]:
    """Limbile invitaților conectați acum (una sau două de fiecare): pentru fiecare, laptopul gazdei
    ține un flux deschis."""
    t = _acum()
    f = _fire.get(s["id"])
    if not f:
        return []
    return sorted({x for p in f["prezenta"].values() if t - p["ultim"] <= PREZENT_S for x in p["limbi"]})


def stare_invitati(s: dict) -> list[dict]:
    """Invitații de acum, în ordinea intrării; cei plecați rămân o vreme, ca „deconectați”."""
    t = _acum()
    prezenta = (_fire.get(s["id"]) or {}).get("prezenta", {})
    return [{"id": i, "nume": p["nume"], "limba": p["limba"], "limbi": list(p["limbi"]),
             "conectat": t - p["ultim"] <= PREZENT_S}
            for i, p in prezenta.items() if t - p["ultim"] <= UITA_INVITAT_S]


def primeste(s: dict, stare: str, limbi: dict) -> dict:
    """Lotul gazdei: frazele noi sau schimbate și fraza deschisă, pe fiecare limbă activă.

    Limbile din lot sunt fluxurile deschise acum pe laptopul gazdei (vin și fără fraze noi). Dacă s-a
    schimbat ceva, citirile invitaților care așteaptă se uită din nou; semnul de viață, fără nimic nou,
    nu le trezește."""
    t = _acum()
    f = _fir(s["id"])
    stare = "pauza" if stare == "pauza" else "live"
    # pauza pusă sau scoasă și gazda care revine după ce a tăcut sunt noutăți pentru invitați
    schimbat = f["stare"] != stare or f["ultim_gazda"] is None or t - f["ultim_gazda"] > GAZDA_TACUTA_S
    f["stare"] = stare
    f["ultim_gazda"] = f["atins"] = t
    active = []
    for limba, date in (limbi or {}).items():
        if limba not in LIMBI or not isinstance(date, dict):
            continue
        active.append(limba)
        fl = _fir_limba(f, limba)
        for x in (date.get("linii") or [])[:MAX_LINII_LOT]:
            linie = _linie(x)
            if linie is None:
                continue
            vechi = fl["linii"].get(linie["k"])
            if vechi and all(vechi[c] == linie[c] for c in ("text", "trad", "limba")):
                continue
            fl["ver"] += 1
            fl["sch"] += 1
            schimbat = True
            fl["linii"][linie["k"]] = {**linie, "v": fl["ver"]}
            fl["max_k"] = max(fl["max_k"], linie["k"])
        if len(fl["linii"]) > MAX_LINII:
            for k in sorted(fl["linii"])[: len(fl["linii"]) - MAX_LINII]:
                del fl["linii"][k]
        deschis = _deschis(date.get("deschis"))
        if deschis != fl["deschis"]:
            fl["deschis"] = deschis
            fl["sch"] += 1
            schimbat = True
    if active != f["active"]:
        schimbat = True
    f["active"] = active
    _uita_vechi(t)
    if schimbat:
        _semnaleaza(s["id"])
    return raspuns_gazda(s)


def raspuns_gazda(s: dict) -> dict:
    """Ce află laptopul gazdei: limbile cerute, invitații și unde a rămas numerotarea fiecărei
    limbi (după o reîncărcare a paginii, frazele noi nu iau numerele celor vechi)."""
    f = _fire.get(s["id"]) or {"limbi": {}}
    return {"cerute": cerute(s), "invitati": stare_invitati(s),
            "max_k": {limba: fl["max_k"] for limba, fl in f["limbi"].items() if fl["max_k"]}}


def _stare(s: dict, f: dict) -> str:
    if incheiata(s):
        return "incheiata"
    if s["stare"] != "live":
        return "asteptare"
    return f["stare"]


def gol(s: dict | None, limba: str, stare: str, ver: int = 0) -> dict:
    """Ce vede invitatul când nu are ce citi: ședința încheiată sau încă neadusă înapoi în memorie."""
    return {"stare": stare, "gazda_activa": False, "pornita": False, "limba": limba, "linii": [],
            "deschis": None, "ver": ver, "titlu": titlu(s) if s else ""}


def citeste(s: dict, id_: str, limba: str, dupa: int, limbi: str = "", inregistreaza: bool = True) -> dict:
    """Ce vede invitatul pe limba lui: frazele schimbate după versiunea `dupa`, de când a intrat.

    Cu două coloane, fiecare citește limba ei cu același bilet, iar `limbi` spune ce arată pagina
    acum („tr,en”): o coloană închisă nu mai cere limba ei de la citirea următoare.

    Prezența și limbile invitatului le scrie citirea când pleacă. Cea care se întoarce după așteptare
    (`inregistreaza=False`) nu le mai scrie: pagina poate să fi renunțat între timp la ea (și-a schimbat
    limba sau a închis o coloană), iar limba veche ar trece din nou drept cerută."""
    t = _acum()
    f = _fir(s["id"])
    f["atins"] = t
    p = f["prezenta"].get(id_)
    if p is None:
        p, inregistreaza = _intrare_noua(f, id_, t), True
    if inregistreaza:
        p["limbi"] = coloane(limba, limbi)
        p["limba"], p["ultim"] = p["limbi"][0], t
    fl = f["limbi"].get(limba)
    if limba not in p["intrare"]:
        # textul de dinainte nu se arată: invitatul vede de când a intrat pe limba asta
        p["intrare"][limba] = fl["max_k"] if fl else 0
    intrare = p["intrare"][limba]
    ver = fl["ver"] if fl else 0
    if dupa > ver:  # serverul a repornit, iar firul a luat-o de la capăt
        dupa = 0
    stare = _stare(s, f)
    gazda_activa = f["ultim_gazda"] is not None and t - f["ultim_gazda"] <= GAZDA_TACUTA_S
    linii, deschis = [], None
    if fl and stare != "incheiata":
        alese = sorted((x for x in fl["linii"].values() if x["v"] > dupa and x["k"] > intrare), key=lambda x: x["k"])
        linii = [{c: x[c] for c in ("k", "text", "trad", "limba", "ms")} for x in alese]
        deschis = fl["deschis"]
    return {
        "stare": stare, "gazda_activa": gazda_activa, "limba": limba,
        "pornita": stare in ("live", "pauza") and gazda_activa and limba in f["active"],
        "linii": linii, "deschis": deschis, "ver": ver, "titlu": titlu(s),
    }


def incheie(s: dict) -> None:
    """Ședința s-a încheiat: linkul dispare, iar frazele și invitații ies din memorie."""
    s["link"] = None
    s.pop("invitati", None)
    f = _fire.get(s["id"])
    if f:
        f["limbi"], f["active"] = {}, []
    _goleste_invitatii(s["id"])


# ── citirea care așteaptă (fraza nouă ajunge la invitat cât o trimite gazda) ─────

def _semnaleaza(sid: str) -> None:
    """S-a schimbat ceva în firul ședinței: citirile care așteaptă se uită din nou."""
    ev = _semnale.pop(sid, None)
    if ev is not None:
        ev.set()


def semn(s: dict | None, id_: str, limba: str, link: str = "") -> str:
    """Amprenta a tot ce arată o citire în afară de frazele de după `dupa`: starea ședinței și a gazdei,
    dacă limba e pornită, frazele și fraza deschisă ale limbii (prin numărătoarea lor de schimbări),
    titlul și dacă biletul invitatului mai e bun (`link` = amprenta din bilet). Pagina o trimite înapoi
    la citirea următoare: cât e aceeași, invitatul n-are nimic nou."""
    if s is None:
        return "-"
    f = _fire.get(s["id"])
    lk = s.get("link")
    bun = bool(lk) and amprenta(lk["cod"]) == link
    if f is None:
        x: tuple = (s["stare"], titlu(s), bun)
    else:
        fl = f["limbi"].get(limba)
        activa = f["ultim_gazda"] is not None and _acum() - f["ultim_gazda"] <= GAZDA_TACUTA_S
        x = (_stare(s, f), activa, limba in f["active"], fl["sch"] if fl else 0, titlu(s), bun, id_ in f["scosi"])
    return hashlib.blake2s(repr(x).encode(), digest_size=6).hexdigest()


async def asteapta(sid: str, semn_acum, v: str, cat_s: float) -> None:
    """Ține citirea unui invitat până când `semn_acum()` nu mai e `v` sau trec `cat_s` secunde (cel mult
    MAX_ASTEPTARE_S). Gazda care trimite ceva nou o trezește pe loc; ce nu trece prin fir (ședința
    oprită pentru moment, gazda care tace) se verifică din nou la fiecare VERIFICA_LA_S."""
    bucla = asyncio.get_running_loop()
    sfarsit = bucla.time() + min(max(float(cat_s), 0.0), MAX_ASTEPTARE_S)
    while (ramas := sfarsit - bucla.time()) > 0:
        ev = _semnale.get(sid)
        if ev is None:
            ev = _semnale[sid] = asyncio.Event()
        try:
            await asyncio.wait_for(ev.wait(), min(ramas, VERIFICA_LA_S))
        except asyncio.TimeoutError:
            pass
        if semn_acum() != v:
            return
