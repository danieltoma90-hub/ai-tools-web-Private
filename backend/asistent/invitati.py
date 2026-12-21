# -*- coding: utf-8 -*-
"""Invitații unei ședințe live: văd doar traducerea, fiecare în limba lui.

Gazda (modulul Asistent Minută) îi adaugă după email. Lista stă în ședință (`s["invitati"]`) și se
salvează cu ea. Laptopul gazdei deschide câte un flux Soniox pentru fiecare limbă cerută de invitați
(limba gazdei se împarte cu fluxul ei) și trimite aici, la ~1 s, frazele fiecărei limbi. Invitații
le citesc tot la ~1 s.

Ambele drumuri merg direct la backend, cu un bilet semnat, nu prin proxy-ul Vercel: o ședință de
6 ore cu 4 invitați ar trece altfel peste 100.000 de cereri prin el, aproape o zecime din cota lunară.

Frazele invitaților stau doar în memorie: nu se salvează și nu intră în minută. Fiecare invitat vede
textul de când a intrat pe limba lui. După încheiere, firul se golește.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import datetime, timezone

LIMBI = ("tr", "en", "ro")
MAX_INVITATI = 20
PREZENT_S = 30  # invitatul e „conectat” dacă a citit în ultimele 30 s
GAZDA_TACUTA_S = 20  # gazda „transmite” dacă a trimis în ultimele 20 s
# biletul ține 10 minute: firul nu întreabă de cont la fiecare citire, iar biletul următor se cere pe
# ruta autentificată, care verifică din nou contul, grupul și invitația (un cont scos pierde firul)
BILET_S = 10 * 60
MAX_LINII = 4000  # pe limbă: o ședință de 6 ore are câteva mii de fraze
MAX_LINII_LOT = 300
MAX_TEXT = 4000
UITA_DUPA_S = 2 * 3600  # un fir fără nicio activitate atâta timp iese din memorie

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Biletele se semnează cu o cheie a procesului. La o repornire a serverului expiră toate, iar
# paginile cer altele prin proxy, unde utilizatorul e autentificat.
_secret = secrets.token_bytes(32)
_fire: dict[str, dict] = {}


def _acum() -> float:
    return time.monotonic()


class EroareInvitat(ValueError):
    pass


class BiletInvalid(Exception):
    pass


# ── lista invitaților (în ședință) ──────────────────────────────────────────

def curata_email(email: str) -> str:
    return (email or "").strip().lower()


def lista(s: dict) -> list[dict]:
    return s.setdefault("invitati", [])


def e_invitat(s: dict, email: str) -> bool:
    email = curata_email(email)
    return bool(email) and any(i["email"] == email for i in s.get("invitati") or [])


def adauga(s: dict, email: str) -> None:
    email = curata_email(email)
    if not _EMAIL.match(email):
        raise EroareInvitat("Adresa de email nu e validă.")
    if email == s["email"]:
        raise EroareInvitat("Ești gazda ședinței: vezi deja totul.")
    invitati = lista(s)
    if any(i["email"] == email for i in invitati):
        return
    if len(invitati) >= MAX_INVITATI:
        raise EroareInvitat(f"Cel mult {MAX_INVITATI} de invitați pe ședință.")
    invitati.append({"email": email, "adaugat": datetime.now(timezone.utc).isoformat(timespec="seconds")})


def scoate(s: dict, email: str) -> None:
    email = curata_email(email)
    s["invitati"] = [i for i in lista(s) if i["email"] != email]
    f = _fire.get(s["id"])
    if f:
        f["prezenta"].pop(email, None)


def titlu(s: dict) -> str:
    return " — ".join(x for x in ((s.get("partener") or {}).get("nume"), s.get("subiect")) if x)


# ── biletele ────────────────────────────────────────────────────────────────

def _b64(date: bytes) -> str:
    return base64.urlsafe_b64encode(date).rstrip(b"=").decode()


def _semn(corp: str) -> str:
    return _b64(hmac.new(_secret, corp.encode(), hashlib.sha256).digest())


def bilet(sid: str, email: str, rol: str) -> str:
    """Bilet de 10 minute pentru firul unei ședințe: `gazda` scrie, `invitat` citește."""
    corp = _b64(json.dumps({"s": sid, "e": curata_email(email), "r": rol, "x": _acum() + BILET_S},
                           separators=(",", ":")).encode())
    return f"{corp}.{_semn(corp)}"


def verifica_bilet(b: str, sid: str) -> dict:
    """Conținutul biletului ({s, e, r, x}); ridică BiletInvalid dacă nu e bun pentru ședință."""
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
        f = {"limbi": {}, "active": [], "stare": "live", "ultim_gazda": None, "prezenta": {}, "atins": _acum()}
        _fire[sid] = f
    return f


def _fir_limba(f: dict, limba: str) -> dict:
    return f["limbi"].setdefault(limba, {"linii": {}, "deschis": None, "ver": 0, "max_k": 0})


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


def cerute(s: dict) -> list[str]:
    """Limbile invitaților conectați acum: pentru fiecare, laptopul gazdei ține un flux deschis."""
    t = _acum()
    f = _fire.get(s["id"])
    if not f:
        return []
    return sorted({p["limba"] for e, p in f["prezenta"].items()
                   if t - p["ultim"] <= PREZENT_S and e_invitat(s, e)})


def stare_invitati(s: dict) -> list[dict]:
    t = _acum()
    prezenta = (_fire.get(s["id"]) or {}).get("prezenta", {})
    rez = []
    for i in lista(s):
        p = prezenta.get(i["email"])
        rez.append({"email": i["email"], "conectat": bool(p) and t - p["ultim"] <= PREZENT_S,
                    "limba": p["limba"] if p else ""})
    return rez


def primeste(s: dict, stare: str, limbi: dict) -> dict:
    """Lotul gazdei: frazele noi sau schimbate și fraza deschisă, pe fiecare limbă activă.

    Limbile din lot sunt fluxurile deschise acum pe laptopul gazdei (vin și fără fraze noi)."""
    t = _acum()
    f = _fir(s["id"])
    f["stare"] = "pauza" if stare == "pauza" else "live"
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
            fl["linii"][linie["k"]] = {**linie, "v": fl["ver"]}
            fl["max_k"] = max(fl["max_k"], linie["k"])
        if len(fl["linii"]) > MAX_LINII:
            for k in sorted(fl["linii"])[: len(fl["linii"]) - MAX_LINII]:
                del fl["linii"][k]
        fl["deschis"] = _deschis(date.get("deschis"))
    f["active"] = active
    _uita_vechi(t)
    return raspuns_gazda(s)


def raspuns_gazda(s: dict) -> dict:
    """Ce află laptopul gazdei: limbile cerute, invitații și unde a rămas numerotarea fiecărei
    limbi (după o reîncărcare a paginii, frazele noi nu iau numerele celor vechi)."""
    f = _fire.get(s["id"]) or {"limbi": {}}
    return {"cerute": cerute(s), "invitati": stare_invitati(s),
            "max_k": {limba: fl["max_k"] for limba, fl in f["limbi"].items() if fl["max_k"]}}


def _stare(s: dict, f: dict) -> str:
    if s["stare"] in ("procesare", "finala"):
        return "incheiata"
    if s["stare"] != "live":
        return "asteptare"
    return f["stare"]


def citeste(s: dict, email: str, limba: str, dupa: int) -> dict:
    """Ce vede invitatul pe limba lui: frazele schimbate după versiunea `dupa`, de când a intrat."""
    t = _acum()
    f = _fir(s["id"])
    f["atins"] = t
    email = curata_email(email)
    p = f["prezenta"].setdefault(email, {"limba": limba, "ultim": t, "intrare": {}})
    p["limba"], p["ultim"] = limba, t
    fl = f["limbi"].get(limba)
    if limba not in p["intrare"]:
        # textul de dinainte nu se arată: invitatul vede de când a intrat pe limba asta
        p["intrare"][limba] = fl["max_k"] if fl else 0
    intrare = p["intrare"][limba]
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
        "linii": linii, "deschis": deschis, "ver": fl["ver"] if fl else 0, "titlu": titlu(s),
    }


def incheie(sid: str) -> None:
    """Ședința s-a încheiat: frazele invitaților ies din memorie."""
    f = _fire.get(sid)
    if f:
        f["limbi"], f["active"] = {}, []
