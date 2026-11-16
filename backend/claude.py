# -*- coding: utf-8 -*-
"""Un singur drum spre Claude pentru tot site-ul.

Toate modulele — Minută, Scenarii, Mockup, Scop CORE, Training, „On this day" —
trec pe aici. Motivul e mai mult decât ordinea: pe Claude Opus 5.5 gândirea e
mereu pornită, iar răspunsul poate începe cu un bloc de gândire. Codul care
citea `resp.content[0].text` ar fi primit text gol. Regulile modelului (efort,
refuzuri, fallback, cache) stau aici o singură dată, nu în șapte locuri.

Comutatoare din setările serverului (Render → Environment), fără deploy:
  CLAUDE_MODEL      implicit claude-opus-5-5
  CLAUDE_FALLBACKS  „default" (implicit): un refuz al filtrelor de siguranță
                    se reia automat pe alt model, pe server; „off" îl oprește.
                    Pune „off" dacă CLAUDE_MODEL e un model care nu acceptă
                    fallback (de exemplu claude-sonnet-4-6).
"""
from __future__ import annotations

import json
import logging
import os
import re
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

MODEL_IMPLICIT = "claude-opus-5-5"
BETA_FALLBACK = "server-side-fallback-2026-07-01"

# Prețul pe milion de tokeni: intrare, ieșire (cu gândirea), citire din cache.
# Scrierea în cache (5 minute) costă 1,25 × intrarea. Modelele necunoscute se
# socotesc la prețul modelului implicit — costul rămâne o estimare.
# Căutarea web (unealta server) se plătește separat: 10 $ la 1.000 de căutări.
PRET_CAUTARE_WEB_USD = 0.01
PRETURI_USD = {
    "claude-opus-5-5": (4.0, 20.0, 0.20),
    "claude-fable-5-2": (8.0, 40.0, 0.20),
    "claude-sonnet-5-5": (2.0, 10.0, 0.20),
    "claude-opus-5": (5.0, 25.0, 0.50),
    "claude-sonnet-4-6": (3.0, 15.0, 0.30),
}

_client = None


def model() -> str:
    return (os.environ.get("CLAUDE_MODEL") or "").strip() or MODEL_IMPLICIT


def fallback_activ() -> bool:
    return (os.environ.get("CLAUDE_FALLBACKS") or "default").strip().lower() != "off"


def client():
    """Un singur client per proces, ca la Supabase."""
    global _client
    if _client is None:
        cheie = os.environ.get("ANTHROPIC_API_KEY", "").strip()
        if not cheie:
            raise RuntimeError("ANTHROPIC_API_KEY lipsă pe server")
        from anthropic import AsyncAnthropic

        _client = AsyncAnthropic(api_key=cheie)
    return _client


def reset_client() -> None:
    global _client
    _client = None


class RefuzModel(Exception):
    """Filtrele de siguranță au refuzat cererea — și pe modelul de rezervă, dacă e activ."""

    def __init__(self, categorie: str | None):
        self.categorie = categorie
        super().__init__(f"refuz ({categorie or 'fără categorie'})")


@dataclass
class Raspuns:
    text: str
    stop_reason: str | None
    usage: Any = None
    model: str = ""
    cost_usd: float = 0.0

    @property
    def trunchiat(self) -> bool:
        """Răspunsul s-a oprit la `max_tokens` — probabil incomplet."""
        return self.stop_reason == "max_tokens"


def _continut(intrebare: str, prefix_cache: str | None) -> str | list[dict]:
    """Mesajul utilizatorului. Cu `prefix_cache`, partea comună mai multor cereri
    stă prima și poartă marcajul de cache, iar întrebarea propriu-zisă vine după —
    un cache e o potrivire de prefix, deci ce diferă trebuie să stea la coadă."""
    if prefix_cache is None:
        return intrebare
    blocuri: list[dict] = [
        {"type": "text", "text": prefix_cache, "cache_control": {"type": "ephemeral"}},
    ]
    if intrebare:
        blocuri.append({"type": "text", "text": intrebare})
    return blocuri


@dataclass
class Consum:
    """Tokenii și costul estimat al apelurilor dintr-o generare."""
    apeluri: int = 0
    intrare: int = 0
    iesire: int = 0
    cache_citit: int = 0
    cache_scris: int = 0
    cost_usd: float = 0.0
    eforturi: set[str] = field(default_factory=set)

    def adauga(self, usage: Any, model_folosit: str, efort: str) -> None:
        self.apeluri += 1
        self.eforturi.add(efort)
        intrare, iesire, citit, scris, cost = cost_apel(usage, model_folosit)
        self.intrare += intrare
        self.iesire += iesire
        self.cache_citit += citit
        self.cache_scris += scris
        self.cost_usd += cost

    def uneste(self, alt: "Consum") -> None:
        """Adună alt contor în acesta (o ședință adună apelurile ei de-a lungul orelor)."""
        self.apeluri += alt.apeluri
        self.intrare += alt.intrare
        self.iesire += alt.iesire
        self.cache_citit += alt.cache_citit
        self.cache_scris += alt.cache_scris
        self.cost_usd += alt.cost_usd
        self.eforturi |= alt.eforturi


def _model_cunoscut(model_folosit: str) -> str:
    """Prețul se caută după numele modelului; răspunsul poate purta un sufix de dată."""
    for cheie in PRETURI_USD:
        if model_folosit == cheie or model_folosit.startswith(cheie + "-"):
            return cheie
    return MODEL_IMPLICIT


def cost_apel(usage: Any, model_folosit: str) -> tuple[int, int, int, int, float]:
    """(intrare, ieșire, cache citit, cache scris, cost în dolari) pentru un apel."""
    def n(obiect: Any, camp: str) -> int:
        return int(getattr(obiect, camp, 0) or 0)

    intrare, iesire = n(usage, "input_tokens"), n(usage, "output_tokens")
    citit, scris = n(usage, "cache_read_input_tokens"), n(usage, "cache_creation_input_tokens")
    cautari = n(getattr(usage, "server_tool_use", None), "web_search_requests")
    p_in, p_out, p_citit = PRETURI_USD[_model_cunoscut(model_folosit)]
    cost = (intrare * p_in + scris * p_in * 1.25 + citit * p_citit + iesire * p_out) / 1e6
    return intrare, iesire, citit, scris, cost + cautari * PRET_CAUTARE_WEB_USD


# Contorul generării curente. Variabila de context trece și în sarcinile pornite
# cu asyncio.gather, iar acestea adaugă în același obiect.
_consum: ContextVar[Consum | None] = ContextVar("claude_consum", default=None)
# Efortul impus pe o generare (testul low/medium al administratorului), peste
# efortul ales de fiecare modul. Se aplică și încălzirii, ca cache-ul să se potrivească.
_efort_impus: ContextVar[str | None] = ContextVar("claude_efort_impus", default=None)

EFORTURI = ("low", "medium", "high")

# Modelul impus pe un bloc de cod (Asistent Minută alege Opus sau Fable pentru minută și
# trece prin generatorul modulului Minută, care nu știe de alegere).
_model_impus: ContextVar[str | None] = ContextVar("claude_model_impus", default=None)


@contextmanager
def cu_model(model_ales: str | None):
    """Apelurile Claude din blocul `with` folosesc `model_ales` (None = modelul obișnuit)."""
    jeton = _model_impus.set(model_ales or None)
    try:
        yield
    finally:
        _model_impus.reset(jeton)


@contextmanager
def numara(efort: str | None = None):
    """Numără consumul apelurilor Claude din blocul `with`; opțional, le impune efortul."""
    c = Consum()
    jeton = _consum.set(c)
    jeton_efort = _efort_impus.set(efort if efort in EFORTURI else None)
    try:
        yield c
    finally:
        _efort_impus.reset(jeton_efort)
        _consum.reset(jeton)


def _parametri(
    *, continut, system: str | None, max_tokens: int, efort: str, cu_fallback: bool,
    model_ales: str | None = None, unelte: list[dict] | None = None, schema: dict | None = None,
) -> dict:
    output_config: dict = {"effort": _efort_impus.get() or efort}
    if schema is not None:
        # ieșire structurată: textul răspunsului e JSON valid după schemă
        output_config["format"] = {"type": "json_schema", "schema": schema}
    p: dict = {
        "model": model_ales or _model_impus.get() or model(),
        "max_tokens": max_tokens,
        # Efortul e singurul control al gândirii pe Opus 5.5 și implicit e „medium";
        # îl spunem mereu explicit, ca o schimbare de implicit să nu ne schimbe costul.
        "output_config": output_config,
        "messages": [{"role": "user", "content": continut}],
    }
    if system:
        p["system"] = system
    if unelte:
        p["tools"] = unelte
    if cu_fallback and fallback_activ():
        p["betas"] = [BETA_FALLBACK]
        p["fallbacks"] = "default"
    return p


def text_din(mesaj: Any) -> str:
    """Textul răspunsului, citit după tipul blocului, nu după poziție."""
    return "".join(
        getattr(b, "text", "") for b in (mesaj.content or []) if getattr(b, "type", None) == "text"
    )


def text_final(mesaj: Any) -> str:
    """Textul de după ultima unealtă. Cu căutarea web, răspunsul începe adesea cu o frază
    („caut…”) înaintea rezultatelor, iar JSON-ul cerut vine abia la sfârșit."""
    blocuri = list(mesaj.content or [])
    neutre = ("text", "thinking", "redacted_thinking")
    ultim = max((i for i, b in enumerate(blocuri) if getattr(b, "type", None) not in neutre), default=-1)
    return "".join(getattr(b, "text", "") for b in blocuri[ultim + 1:] if getattr(b, "type", None) == "text")


def _jurnalizeaza(mesaj: Any, efort: str) -> None:
    u = getattr(mesaj, "usage", None)
    if u is None:
        return
    contor = _consum.get()
    if contor is not None:
        contor.adauga(u, str(getattr(mesaj, "model", None) or model()), _efort_impus.get() or efort)
    logger.info(
        "claude %s: intrare=%s iesire=%s cache_citit=%s cache_scris=%s stop=%s",
        getattr(mesaj, "model", model()),
        getattr(u, "input_tokens", None),
        getattr(u, "output_tokens", None),
        getattr(u, "cache_read_input_tokens", None),
        getattr(u, "cache_creation_input_tokens", None),
        getattr(mesaj, "stop_reason", None),
    )


# Unealta server (căutarea web) poate opri o tură lungă cu „pause_turn"; o trimitem înapoi
# ca să continue pe server. Plafonul ține un răspuns blocat departe de o buclă fără sfârșit.
MAX_RELUARI_PAUZA = 4


async def raspunde(
    intrebare: str,
    *,
    max_tokens: int,
    efort: str = "medium",
    system: str | None = None,
    prefix_cache: str | None = None,
    model_ales: str | None = None,
    blocuri: list[dict] | None = None,
    unelte: list[dict] | None = None,
    schema: dict | None = None,
) -> Raspuns:
    """Un apel Claude, prin streaming.

    Streaming-ul nu e pentru afișare: cu gândirea pornită, un răspuns lung poate
    depăși limita de 10 minute a unui apel obișnuit, pe care SDK-ul o refuză din
    start pentru valori mari de `max_tokens`.

    `model_ales` alege modelul acestui apel (altfel CLAUDE_MODEL). `blocuri` dă conținutul
    ca blocuri gata făcute, cu marcajele lor de cache — pentru prefixe care cresc la coadă,
    ca transcrierea unei ședințe; `intrebare`, dacă nu e goală, vine după ele.
    `unelte` — uneltele server (căutarea web); `schema` — ieșire JSON după o schemă.
    """
    if blocuri is not None:
        continut: str | list[dict] = list(blocuri) + (
            [{"type": "text", "text": intrebare}] if intrebare else [])
    else:
        continut = _continut(intrebare, prefix_cache)
    params = _parametri(
        continut=continut, system=system, max_tokens=max_tokens, efort=efort, cu_fallback=True,
        model_ales=model_ales, unelte=unelte, schema=schema,
    )
    cost = 0.0
    for _ in range(MAX_RELUARI_PAUZA + 1):
        async with client().beta.messages.stream(**params) as stream:
            mesaj = await stream.get_final_message()
        _jurnalizeaza(mesaj, efort)
        u = getattr(mesaj, "usage", None)
        if u is not None:
            cost += cost_apel(u, str(getattr(mesaj, "model", None) or params["model"]))[4]
        if mesaj.stop_reason != "pause_turn":
            break
        params["messages"] = params["messages"] + [{"role": "assistant", "content": mesaj.content}]

    if mesaj.stop_reason == "refusal":
        detalii = getattr(mesaj, "stop_details", None)
        raise RefuzModel(getattr(detalii, "category", None))
    if mesaj.stop_reason == "max_tokens":
        logger.warning("claude: răspuns oprit la max_tokens=%s", max_tokens)
    text = text_final(mesaj) if unelte else text_din(mesaj)
    return Raspuns(text, mesaj.stop_reason, getattr(mesaj, "usage", None),
                   str(getattr(mesaj, "model", None) or params["model"]), cost)


@dataclass
class Incalzire:
    """Ce s-a întâmplat la încălzire — pentru Diagnostic, care altfel ar vedea doar
    „cache: nu a citit nimic" fără să știe de ce."""
    usage: Any = None
    cu_fallback: bool = False
    eroare: str = ""

    @property
    def scris(self) -> int:
        return int(getattr(self.usage, "cache_creation_input_tokens", 0) or 0)


# Textul de după punctul de cache, ca în exemplul oficial de încălzire: e citit la
# prefill, dar nu primește răspuns (max_tokens=0). Nu intră în cache.
_INLOCUITOR = "warmup"


async def incalzeste_cache(
    prefix: str, *, efort: str = "medium", system: str | None = None
) -> Incalzire:
    """Scrie în cache prefixul comun, înaintea cererilor paralele care îl folosesc.

    Un cache devine citibil abia după ce primul răspuns începe să curgă, așa că N
    cereri pornite deodată plătesc toate prețul întreg. O cerere cu `max_tokens=0`
    scrie cache-ul fără să genereze nimic; cererile de după îl citesc.

    Efortul și sistemul trebuie să fie identice cu ale cererilor reale — fac parte
    din ce se pune în cache. Totul e „best effort": dacă încălzirea eșuează,
    cererile merg mai departe fără cache, adică exact ca înainte — și nu ridică
    excepții. Dacă varianta cu fallback e refuzată din orice motiv, se încearcă și
    fără: fallback-ul e rutare, nu face parte din promptul pus în cache.
    """
    from anthropic import BadRequestError

    erori = []
    for cu_fallback in (True, False) if fallback_activ() else (False,):
        params = _parametri(
            continut=_continut(_INLOCUITOR, prefix), system=system,
            max_tokens=0, efort=efort, cu_fallback=cu_fallback,
        )
        try:
            mesaj = await client().beta.messages.create(**params)
            _jurnalizeaza(mesaj, efort)
            return Incalzire(getattr(mesaj, "usage", None), cu_fallback, "; ".join(erori))
        except BadRequestError as e:
            erori.append(f"{'cu' if cu_fallback else 'fără'} fallback: {e}")
            logger.warning("claude: încălzirea cache-ului refuzată (%s fallback): %s",
                           "cu" if cu_fallback else "fără", e)
        except Exception as e:
            logger.warning("claude: încălzirea cache-ului a eșuat: %s", e)
            return Incalzire(eroare=f"{type(e).__name__}: {e}")
    return Incalzire(eroare="; ".join(erori))


def parse_json(text: str, *, repara: bool = True) -> Any:
    """JSON-ul din răspuns, chiar dacă vine în bloc ```json, cu text în jur sau ciobit.

    `repara=False` refuză JSON-ul ciobit în loc să-l completeze — pentru apelanții
    care preferă să sară un lot decât să primească o listă tăiată în tăcere.
    """
    m = re.search(r"```(?:json)?\s*([\s\S]+?)\s*```", text)
    candidat = m.group(1) if m else text
    try:
        return json.loads(candidat)
    except json.JSONDecodeError:
        pass

    bloc = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])", candidat)
    if bloc:
        try:
            return json.loads(bloc.group(1))
        except json.JSONDecodeError:
            pass

    if not repara:
        raise ValueError(f"Răspuns cu JSON invalid: {text[:200]}")

    from json_repair import repair_json

    reparat = repair_json(bloc.group(1) if bloc else candidat)
    if reparat and reparat.strip() not in ("", "null", '""'):
        return json.loads(reparat)
    raise ValueError(f"Răspuns care nu conține JSON: {text[:200]}")
