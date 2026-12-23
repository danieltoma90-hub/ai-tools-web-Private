# -*- coding: utf-8 -*-
"""Ce face Claude în Asistent Minută: corelările din timpul ședinței, răspunsurile din manual,
discuția, fișa partenerului, calibrarea agendei, verificarea sensului și comparația cu minuta
din VTT. Toate apelurile trec prin `claude.py`.

Cache-ul: contextul ședinței (fișa, agenda de la start, documentele bifate, glosarul) e un bloc
fix, iar transcrierea vine după el în blocuri care doar se adaugă la coadă — câte unul la fiecare
scanare, scris cu codurile vorbitorilor (V1, V2…), nu cu numele lor. Numele, trecerile între
subiecte și unirile de vorbitori intră ca linii noi la coadă. Așa, ce s-a trimis o dată rămâne
identic, iar scanarea următoare citește din cache tot ce era înainte.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from datetime import date

import claude
from asistent import manuale
from asistent import sesiune as ses
from asistent import transcriere as tr

logger = logging.getLogger(__name__)

PRAG_INCREDERE = 0.6
MAX_CARDURI_SCANARE = 4
SCANARE_DUPA_MS = 90_000
SCANARE_CUVINTE = 150
SCANARE_SUBIECT_CUVINTE = 40
LIMBI_NUME = {"tr": "turcă", "en": "engleză", "ro": "română"}

TIPURI_CARD = {
    "cine_vorbeste": "Cine vorbește",
    "legatura_azi": "Se leagă de ce s-a spus azi",
    "contradictie_minuta": "Nu se potrivește cu minuta anterioară",
    "discutie_anterioara": "Apare în minutele sau documentele anterioare",
    "manual": "Manual Charisma",
    "clarificare": "De clarificat",
    "minuta": "Pentru minută",
    "sistem": "Asistentul",
}

SISTEM = """Ești asistentul de ședință al unui consultant TotalSoft care implementează Charisma ERP. \
Urmărești transcrierea live a unei ședințe cu un client (în turcă, engleză sau română) și îl ajuți \
pe consultant în timpul ședinței, în scris.

Reguli:
- Nimic peste surse: folosești doar transcrierea, contextul dat (fișa partenerului, agenda, minutele \
și documentele anterioare, glosarul) și manualele Charisma, când sunt date.
- Ce deduci fără să fie spus explicit marchezi [DEDUCȚIE]. Ce manualul nu confirmă primește \
[DE CONFIRMAT INTERN].
- Denumirile Charisma (module, tranzacții, ecrane) le iei doar din manuale; nu inventa nume.
- Vorbitorii apar cu coduri (V1, V2…). Nu ghici numele nimănui: un nume vine doar din prezentarea \
omului sau din liniile „— Vn este … —”.
- Transcrierea automată greșește uneori cuvinte; ține cont de glosar și de context.
- Scrii în română, scurt și concret. Puține și bune: un card slab distrage consultantul."""

SCHEMA_SCANARE = {
    "type": "object",
    "properties": {
        "carduri": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "tip": {"type": "string", "enum": ["legatura_azi", "contradictie_minuta", "discutie_anterioara",
                                                    "clarificare", "minuta"]},
                "titlu": {"type": "string"},
                "text": {"type": "string"},
                "trimiteri": {"type": "array", "items": {
                    "type": "object",
                    "properties": {"tip": {"type": "string", "enum": ["ora", "document", "manual"]},
                                   "eticheta": {"type": "string"}, "ora": {"type": "string"}},
                    "required": ["tip", "eticheta", "ora"], "additionalProperties": False}},
                "intrebare": {"type": "string"},
                "minuta_tip": {"type": "string", "enum": ["", "decizie", "actiune", "deschis"]},
                "incredere": {"type": "number"},
            },
            "required": ["tip", "titlu", "text", "trimiteri", "intrebare", "minuta_tip", "incredere"],
            "additionalProperties": False}},
        "prezentari": {"type": "array", "items": {
            "type": "object",
            "properties": {"cod": {"type": "string"}, "nume": {"type": "string"},
                           "ora": {"type": "string"}, "citat": {"type": "string"}},
            "required": ["cod", "nume", "ora", "citat"], "additionalProperties": False}},
        "subiect": {
            "type": "object",
            "properties": {"tip": {"type": "string", "enum": ["niciunul", "schimbare", "nou"]},
                           "subiect_id": {"type": "string"}, "titlu": {"type": "string"},
                           "motiv": {"type": "string"}},
            "required": ["tip", "subiect_id", "titlu", "motiv"], "additionalProperties": False},
        "intrebari_manual": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["carduri", "prezentari", "subiect", "intrebari_manual"],
    "additionalProperties": False,
}

SCHEMA_MANUAL = {
    "type": "object",
    "properties": {"raspunsuri": {"type": "array", "items": {
        "type": "object",
        "properties": {"intrebare": {"type": "string"}, "raspuns": {"type": "string"},
                       "modul": {"type": "string"}, "capitol": {"type": "string"},
                       "confirmat": {"type": "boolean"}},
        "required": ["intrebare", "raspuns", "modul", "capitol", "confirmat"], "additionalProperties": False}}},
    "required": ["raspunsuri"], "additionalProperties": False,
}

SCHEMA_FISA = {
    "type": "object",
    "properties": {
        "nume_oficial": {"type": "string"},
        "pe_scurt": {"type": "array", "items": {"type": "string"}},
        "investitii": {"type": "array", "items": {
            "type": "object", "properties": {"text": {"type": "string"}, "an": {"type": "string"},
                                             "sursa": {"type": "string"}},
            "required": ["text", "an", "sursa"], "additionalProperties": False}},
        "cifre": {"type": "array", "items": {
            "type": "object", "properties": {"indicator": {"type": "string"}, "an": {"type": "string"},
                                             "valoare": {"type": "string"}, "sursa": {"type": "string"}},
            "required": ["indicator", "an", "valoare", "sursa"], "additionalProperties": False}},
        "de_spus": {"type": "array", "items": {"type": "string"}},
        "surse": {"type": "array", "items": {
            "type": "object", "properties": {"titlu": {"type": "string"}, "url": {"type": "string"}},
            "required": ["titlu", "url"], "additionalProperties": False}},
        "observatii": {"type": "string"},
    },
    "required": ["nume_oficial", "pe_scurt", "investitii", "cifre", "de_spus", "surse", "observatii"],
    "additionalProperties": False,
}

SCHEMA_CALIBRARE = {
    "type": "object",
    "properties": {"subiecte": {"type": "array", "items": {
        "type": "object",
        "properties": {"titlu": {"type": "string"}, "motiv": {"type": "string"},
                       "sursa": {"type": "string", "enum": ["CORE", "domeniu", "fisa", "context"]}},
        "required": ["titlu", "motiv", "sursa"], "additionalProperties": False}}},
    "required": ["subiecte"], "additionalProperties": False,
}

SCHEMA_SENS = {
    "type": "object",
    "properties": {"locuri": {"type": "array", "items": {
        "type": "object",
        "properties": {"ora": {"type": "string"}, "auzit": {"type": "string"},
                       "propunere": {"type": "string"}, "motiv": {"type": "string"}},
        "required": ["ora", "auzit", "propunere", "motiv"], "additionalProperties": False}}},
    "required": ["locuri"], "additionalProperties": False,
}

SCHEMA_COMPARA = {
    "type": "object",
    "properties": {
        "rezumat": {"type": "string"},
        "doar_in_asistent": {"type": "array", "items": {"type": "string"}},
        "doar_in_vtt": {"type": "array", "items": {"type": "string"}},
        "diferente": {"type": "array", "items": {
            "type": "object",
            "properties": {"subiect": {"type": "string"}, "asistent": {"type": "string"},
                           "vtt": {"type": "string"}, "observatie": {"type": "string"}},
            "required": ["subiect", "asistent", "vtt", "observatie"], "additionalProperties": False}},
        "nume_si_cifre": {"type": "array", "items": {
            "type": "object",
            "properties": {"asistent": {"type": "string"}, "vtt": {"type": "string"},
                           "observatie": {"type": "string"}},
            "required": ["asistent", "vtt", "observatie"], "additionalProperties": False}},
        "verdict": {"type": "string"},
    },
    "required": ["rezumat", "doar_in_asistent", "doar_in_vtt", "diferente", "nume_si_cifre", "verdict"],
    "additionalProperties": False,
}


def claude_configurat() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY", "").strip())


def _json(text: str) -> dict:
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return claude.parse_json(text)


async def _apel(s: dict | None, intrebare: str, **kw) -> claude.Raspuns:
    """Un apel Claude cu costul adunat la ședință (dacă e dată)."""
    with claude.numara() as c:
        try:
            return await claude.raspunde(intrebare, **kw)
        finally:
            if s is not None:
                ses.adauga_consum(s, c)


# ── blocurile pentru cache ──────────────────────────────────────────────────

def text_bloc_context(s: dict, context_documente: str, fisa: dict | None) -> str:
    """Contextul fix al ședinței; se construiește o dată, la pornire."""
    st = s["setari"]
    p = s["partener"]
    linii = [
        "=== ȘEDINȚA ===",
        f"Partener: {p.get('nume', '')}{' (' + p['tara'] + ')' if p.get('tara') else ''}",
        f"Subiectul ședinței: {s.get('subiect') or '—'}",
        f"Domeniul de activitate: {st.get('domeniu') or '—'}",
        f"Data: {s['creat'][:10]}",
        f"Limba de start a discuției: {LIMBI_NUME.get(st['limba_start'], st['limba_start'])}",
    ]
    if st.get("participanti"):
        linii.append("Participanți cunoscuți: " + "; ".join(
            f"{x['nume']}{' (' + x['org'] + ')' if x.get('org') else ''}{' – ' + x['rol'] if x.get('rol') else ''}"
            for x in st["participanti"]))
    if st.get("glosar"):
        linii.append("Glosar (nume și termeni care pot apărea): " + ", ".join(st["glosar"]))
    if s.get("agenda"):
        linii.append("Agenda la începutul ședinței:")
        linii += [f"  [{t['id']}] {t['titlu']}" for t in s["agenda"]]
    if fisa:
        linii.append("\n=== FIȘA PARTENERULUI (informații publice) ===")
        linii += [f"- {x}" for x in fisa.get("pe_scurt", [])[:8]]
    if context_documente:
        linii.append("\n=== CONTEXT DIN DISCUȚIILE ȘI DOCUMENTELE ANTERIOARE ===")
        linii.append("Minutele ședințelor anterioare și documentele încărcate de consultant; fiecare începe cu "
                     "„--- tip: nume ---”, iar numele e cel după care îl citezi.")
        linii.append(context_documente)
    return "\n".join(linii)


def _linii_transcriere(s: dict, seg: list[dict], de_la_n: int, pana_la_n: int,
                       ev_de_la: int, ev_pana_la: int) -> str:
    evenimente = s["evenimente"][ev_de_la:ev_pana_la]
    linii, ei = [], 0
    for x in seg:
        if x["n"] < de_la_n or x["n"] > pana_la_n:
            continue
        while ei < len(evenimente) and evenimente[ei]["dupa_n"] < x["n"]:
            linii.append(evenimente[ei]["text"])
            ei += 1
        limba = f" ({x['limba']})" if x.get("limba") else ""
        linii.append(f"[{tr.hms(x['start'])}] {x['v']}{limba}: {x['text']}")
    linii += [e["text"] for e in evenimente[ei:]]
    return "\n".join(linii)


def blocuri_transcriere(s: dict, *, adauga_bloc: bool) -> tuple[list[dict], str]:
    """Blocurile de transcriere deja trimise (identice) plus, cu `adauga_bloc`, unul nou cu ce
    s-a spus de la ultima scanare. Întoarce (blocuri, coada netrimisă încă în niciun bloc)."""
    seg = ses.segmente(s)
    granite = s["scanare"].setdefault("blocuri", [])
    blocuri = []
    for g in granite:
        text = _linii_transcriere(s, seg, g["de_la_n"], g["pana_la_n"], g["ev_de_la"], g["ev_pana_la"])
        blocuri.append({"type": "text", "text": text or "(liniște)"})
    ultim_n = granite[-1]["pana_la_n"] if granite else 0
    ultim_ev = granite[-1]["ev_pana_la"] if granite else 0
    acum_n, acum_ev = ses.ack(s), len(s["evenimente"])
    coada = _linii_transcriere(s, seg, ultim_n + 1, acum_n, ultim_ev, acum_ev)
    if adauga_bloc and (acum_n > ultim_n or acum_ev > ultim_ev):
        granite.append({"de_la_n": ultim_n + 1, "pana_la_n": acum_n, "ev_de_la": ultim_ev, "ev_pana_la": acum_ev})
        blocuri.append({"type": "text", "text": coada or "(liniște)"})
        coada = ""
    return blocuri, coada


def _cu_cache(bloc_context: str, blocuri: list[dict]) -> list[dict]:
    """Contextul și ultimul bloc de transcriere poartă marcajul de cache."""
    rez = [{"type": "text", "text": "=== CONTEXT ===\n" + bloc_context, "cache_control": {"type": "ephemeral"}}]
    if blocuri:
        rez.append({"type": "text", "text": "=== TRANSCRIEREA ȘEDINȚEI (în ordine) ==="})
        rez += [dict(b) for b in blocuri]
        rez[-1]["cache_control"] = {"type": "ephemeral"}
    return rez


# ── scanarea periodică ──────────────────────────────────────────────────────

def scanare_datorata(s: dict, timp_ms: int) -> str | None:
    """„subiect” (după o trecere în agendă), „rutina” sau None. Niciodată două deodată."""
    rt = ses.runtime(s)
    if s["stare"] != "live" or (rt.get("scan") and not rt["scan"].done()) or not claude_configurat():
        return None
    if ses.peste_limita(s) or not s["setari"].get("asistent_activ", True):
        return None  # peste limita de cost sau asistentul oprit (doar transcriere și traducere)
    cuvinte_noi = tr.numar_cuvinte(ses.segmente(s)) - s["scanare"]["cuvinte"]
    if s["scanare"].get("subiect_schimbat") and cuvinte_noi >= SCANARE_SUBIECT_CUVINTE:
        return "subiect"
    if timp_ms - s["scanare"]["ultima_ms"] >= SCANARE_DUPA_MS and cuvinte_noi >= SCANARE_CUVINTE:
        return "rutina"
    return None


def _instructiune_scanare(s: dict, motiv: str, de_la_ms: int) -> str:
    st = s["setari"]
    curent = next((t for t in s["agenda"] if t["stare"] == "curent"), None)
    agenda = "\n".join(f"  [{t['id']}] {t['titlu']} — {t['stare']}" for t in s["agenda"]) or "  (fără agendă)"
    existente = "\n".join(f"  - {c['titlu']}" for c in s["carduri"][-40:] if c["tip"] != "sistem") or "  (niciunul)"
    limba_q = LIMBI_NUME.get(st["limba_intrebari"], "engleză")
    sugestii = "Da" if st.get("sugestii_agenda", True) else "Nu"
    manual = "Da" if st.get("manuale") else "Nu"
    return f"""=== CE AI DE FĂCUT ACUM ===
Ora curentă din ședință: {tr.hms(ses.segmente(s)[-1]['end'] if ses.segmente(s) else 0)}. \
Analizezi în special ce s-a spus de la {tr.hms(de_la_ms)} încoace, legat de tot ce era înainte și de context.
Subiectul curent din agendă: {curent['titlu'] if curent else '—'}{' (tocmai s-a trecut la el)' if motiv == 'subiect' else ''}.
Agenda acum:
{agenda}
Cardurile deja date (nu le repeta, nici reformulate):
{existente}

Întoarce JSON după schemă:
1. „carduri” (cel mult {MAX_CARDURI_SCANARE}, de preferat 0–2; doar ce ajută consultantul acum):
   - legatura_azi: ce se spune acum se leagă de ceva spus mai devreme azi (confirmă, completează, \
contrazice). Trimiteri la ambele ore.
   - contradictie_minuta: contrazice o decizie sau o informație din minutele anterioare sau din \
documentele încărcate, aflate în context. Trimitere la document și capitol.
   - discutie_anterioara: subiectul apare și în minutele anterioare sau în documentele încărcate din \
context; spune ce s-a spus sau s-a decis acolo. Trimitere la document și capitol.
   - clarificare: o cifră, un termen, un responsabil sau o cerință neclară, de lămurit acum.
   - minuta: o decizie, o acțiune (cu responsabil și termen, dacă s-au spus) sau un punct rămas \
deschis, spus explicit. Pune minuta_tip.
   Fiecare card: titlu scurt (până la 8 cuvinte), text de 1–3 propoziții în română, trimiteri \
(„ora” în format hh:mm:ss pentru tipul „ora”, altfel ""; la tipul „document”, eticheta e numele \
documentului din context și capitolul), întrebarea propusă în {limba_q} (sau "" dacă nu e cazul) și \
încrederea între 0 și 1. Sub {PRAG_INCREDERE} nu se afișează.
2. „prezentari”: doar prezentările explicite din fragmentul nou („mă numesc…”, „ben … / adım …”, \
„I'm … / my name is …”), cu codul vorbitorului care se prezintă, numele exact cum l-a spus, ora și \
citatul. NU când cineva e strigat sau pomenit pe nume.
3. „subiect”: sugestii de agendă active: {sugestii}. Dacă da și discuția a trecut clar (de peste un \
minut) la alt subiect din agendă → tip „schimbare” cu subiect_id; la un subiect care nu e în agendă \
→ tip „nou” cu un titlu scurt; altfel „niciunul”. Motivul într-o propoziție.
4. „intrebari_manual”: manualele Charisma sunt active: {manual}. Dacă da și în fragmentul nou e o \
chestiune despre cum face Charisma standard ceva, scrie cel mult 2 întrebări scurte pentru manual; \
altfel listă goală."""


def _card(s: dict, tip: str, titlu: str, text: str, *, trimiteri=None, intrebare: str = "",
          minuta_tip: str = "", incredere: float = 1.0, ms: int = 0, extra: dict | None = None) -> dict:
    card = {
        "id": uuid.uuid4().hex[:10], "tip": tip, "eticheta": TIPURI_CARD.get(tip, tip),
        "titlu": titlu.strip()[:120], "text": text.strip()[:1200], "trimiteri": trimiteri or [],
        "intrebare": (intrebare or "").strip()[:400], "minuta_tip": minuta_tip or "",
        "incredere": round(float(incredere or 0), 2), "creat_ms": ms, "stare": "",
        "ver": s["ver"] + 1, **(extra or {}),
    }
    s["carduri"].append(card)
    return card


def _norm(t: str) -> str:
    """Cheia de deduplicare a unui card: cuvintele titlului, fără diacritice și ordine."""
    return " ".join(sorted(tr._cuvinte_normalizate(t)))


def aplica_scanare(s: dict, date: dict, ms: int) -> int:
    """Pune în ședință ce a întors scanarea; întoarce câte carduri noi au apărut."""
    vazute = {_norm(c["titlu"]) for c in s["carduri"]}
    noi = 0
    for c in (date.get("carduri") or [])[:MAX_CARDURI_SCANARE]:
        if float(c.get("incredere") or 0) < PRAG_INCREDERE or not c.get("titlu"):
            continue
        cheie = _norm(c["titlu"])
        if cheie in vazute:
            continue
        vazute.add(cheie)
        trimiteri = []
        for t in c.get("trimiteri") or []:
            trimiteri.append({"tip": t.get("tip", "ora"), "eticheta": t.get("eticheta", ""),
                              "ms": tr.din_hms(t.get("ora", "")) if t.get("tip") == "ora" else None})
        _card(s, c.get("tip", "clarificare"), c["titlu"], c.get("text", ""), trimiteri=trimiteri,
              intrebare=c.get("intrebare", ""), minuta_tip=c.get("minuta_tip", ""),
              incredere=c.get("incredere", 0), ms=ms)
        noi += 1

    for p in date.get("prezentari") or []:
        cod, nume = str(p.get("cod") or "").strip(), str(p.get("nume") or "").strip()
        if not re.fullmatch(r"V\d+", cod) or not nume:
            continue
        v = ses.vorbitor(s, cod)
        if v.get("nume") or (v.get("sugestie") or {}).get("nume") == nume:
            continue
        p_ms = tr.din_hms(p.get("ora", "")) or ms
        v["sugestie"] = {"nume": nume, "ms": p_ms, "citat": str(p.get("citat") or "")[:300]}
        v["ver"] = s["ver"] + 1
        _card(s, "cine_vorbeste", f"{cod} s-a prezentat: {nume}",
              f"La {tr.hms(p_ms)}: „{v['sugestie']['citat']}”",
              trimiteri=[{"tip": "ora", "eticheta": tr.hms(p_ms), "ms": p_ms}], ms=ms,
              extra={"cod": cod, "nume": nume})
        noi += 1

    sub = date.get("subiect") or {}
    if s["setari"].get("sugestii_agenda", True) and sub.get("tip") in ("schimbare", "nou"):
        curent = next((t["id"] for t in s["agenda"] if t["stare"] == "curent"), None)
        if not (sub["tip"] == "schimbare" and sub.get("subiect_id") == curent):
            s["sugestie_subiect"] = {"tip": sub["tip"], "subiect_id": sub.get("subiect_id", ""),
                                     "titlu": sub.get("titlu", "")[:160], "motiv": sub.get("motiv", "")[:300],
                                     "ms": ms, "id": uuid.uuid4().hex[:8]}
    return noi


async def scaneaza(s: dict, motiv: str, bloc_context: str) -> None:
    """O scanare: trimite transcrierea nouă, primește carduri, prezentări, sugestia de subiect."""
    de_la_ms = s["scanare"]["ultima_ms"]
    cuvinte = tr.numar_cuvinte(ses.segmente(s))
    timp = ses.segmente(s)[-1]["end"] if ses.segmente(s) else 0
    s["scanare"]["subiect_schimbat"] = False
    try:
        blocuri, _ = blocuri_transcriere(s, adauga_bloc=True)
        r = await _apel(
            s, _instructiune_scanare(s, motiv, de_la_ms), max_tokens=8000,
            efort="medium" if motiv == "subiect" else "low", system=SISTEM,
            model_ales=s["setari"]["model_live"], blocuri=_cu_cache(bloc_context, blocuri),
            schema=SCHEMA_SCANARE,
        )
        date = _json(r.text)
        aplica_scanare(s, date, timp)
        s["scanare"]["eroare"] = ""
        intrebari = [q for q in (date.get("intrebari_manual") or []) if q][:2]
        if intrebari and s["setari"].get("manuale"):
            await raspunde_din_manual(s, intrebari)
    except Exception as e:
        from ai_errors import mesaj_pentru_utilizator
        mesaj = mesaj_pentru_utilizator(e)
        logger.warning("asistent: scanarea a eșuat (%s): %s", s["id"], e)
        if mesaj != s["scanare"].get("eroare"):
            try:
                import jurnal
                jurnal.inregistreaza("asistent-minuta", s["email"], mesaj, f"{type(e).__name__}: {e}")
            except Exception:
                pass
        s["scanare"]["eroare"] = mesaj
    finally:
        s["scanare"]["ultima_ms"] = timp
        s["scanare"]["cuvinte"] = cuvinte
        s["scanare"]["n"] += 1
        if ses.peste_limita(s) and not s["scanare"].get("oprita_limita"):
            s["scanare"]["oprita_limita"] = True
            _card(s, "sistem", "Limita de cost a ședinței a fost atinsă",
                  f"Corelările s-au oprit la {s['cost']['claude_usd']:.2f} $ (limita: "
                  f"{s['setari']['limita_usd']:.2f} $). Transcrierea continuă. O poți ridica din antet.",
                  ms=timp)
        ses.schimbat(s)


# ── manualul ────────────────────────────────────────────────────────────────

def module_pentru(s: dict) -> list[str]:
    disponibile = manuale.disponibile()
    alese = [m for m in s["setari"].get("module_manuale") or [] if m in disponibile]
    return alese or [m for m in manuale.propune([t["titlu"] for t in s["agenda"]]) if m in disponibile][:3]


def _coada_text(s: dict, minute: int = 5) -> str:
    seg = ses.segmente(s)
    if not seg:
        return ""
    prag = seg[-1]["end"] - minute * 60_000
    return tr.text_transcriere([x for x in seg if x["end"] >= prag], ses.nume_coduri(s), cu_limba=True)


async def raspunde_din_manual(s: dict, intrebari: list[str]) -> int:
    module = module_pentru(s)
    text_manual = manuale.bloc(module)
    if not text_manual:
        return 0
    instr = ("=== ÎNTREBĂRI PENTRU MANUAL ===\n" + "\n".join(f"- {q}" for q in intrebari)
             + "\n\nContextul (ultimele minute din ședință):\n" + _coada_text(s)
             + "\n\nRăspunde din manual, pentru fiecare întrebare: 2–4 propoziții în română, modulul, "
               "capitolul (titlul secțiunii din manual) și dacă manualul o spune explicit (confirmat). "
               "Ce manualul nu acoperă: spune asta și pune confirmat=false.")
    r = await _apel(s, instr, max_tokens=6000, efort="medium", system=SISTEM, model_ales=s["setari"]["model_live"],
                    blocuri=[{"type": "text", "text": text_manual, "cache_control": {"type": "ephemeral"}}],
                    schema=SCHEMA_MANUAL)
    timp = ses.segmente(s)[-1]["end"] if ses.segmente(s) else 0
    n = 0
    for x in _json(r.text).get("raspunsuri") or []:
        text = x.get("raspuns", "")
        if not x.get("confirmat"):
            text += " [DE CONFIRMAT INTERN]"
        _card(s, "manual", x.get("intrebare", "Manual Charisma")[:120], text,
              trimiteri=[{"tip": "manual", "eticheta": f"{x.get('modul', '')} › {x.get('capitol', '')}", "ms": None}],
              ms=timp)
        n += 1
    ses.schimbat(s)
    return n


# ── discuția ────────────────────────────────────────────────────────────────

INTREBARI_RAPIDE = [
    "Ce s-a decis până acum?",
    "Ce n-am discutat încă din agendă?",
    "Ce întrebări ar trebui să pun acum?",
    "Rezumă ultimele 10 minute.",
]


CITARE_SURSE = ("Ce vine din transcriere poartă ora între paranteze drepte, de forma [00:12:30]; ce vine "
                 "dintr-o minută anterioară sau dintr-un document poartă numele lui din context, tot între "
                 "paranteze drepte.")


async def raspunde_intrebarii(s: dict, item: dict, bloc_context: str) -> None:
    intrebare = item["intrebare"]
    try:
        if item.get("cu_manual") and s["setari"].get("manuale") and manuale.bloc(module_pentru(s)):
            # manualul rămâne primul bloc: cache-ul lui e comun cu răspunsurile din manual de la corelări
            blocuri = [{"type": "text", "text": manuale.bloc(module_pentru(s)), "cache_control": {"type": "ephemeral"}},
                       {"type": "text", "text": "=== CONTEXT ===\n" + bloc_context, "cache_control": {"type": "ephemeral"}}]
            instr = ("=== TRANSCRIEREA RECENTĂ ===\n" + _coada_text(s, 15)
                     + f"\n\n=== ÎNTREBAREA CONSULTANTULUI ===\n{intrebare}\n\nRăspunde în română, scurt, "
                       "din manual, din transcriere și din context: minutele anterioare și documentele încărcate. "
                     + CITARE_SURSE + " Ce manualul nu confirmă marchezi [DE CONFIRMAT INTERN].")
        else:
            blocuri_tr, coada = blocuri_transcriere(s, adauga_bloc=False)
            blocuri = _cu_cache(bloc_context, blocuri_tr)
            nume = ses.nume_coduri(s)
            instr = ((f"=== CE S-A SPUS DE LA ULTIMA SCANARE ===\n{coada}\n\n" if coada else "")
                     + (("Numele vorbitorilor: " + ", ".join(f"{c} = {n}" for c, n in nume.items()) + "\n\n") if nume else "")
                     + f"=== ÎNTREBAREA CONSULTANTULUI ===\n{intrebare}\n\nCaută răspunsul în transcrierea ședinței "
                       "și în context: minutele anterioare și documentele încărcate. Răspunde în română, scurt și "
                       "concret. " + CITARE_SURSE + " Nimic peste surse; deducțiile marcate [DEDUCȚIE].")
        r = await _apel(s, instr, max_tokens=4000, efort="medium", system=SISTEM,
                        model_ales=s["setari"]["model_live"], blocuri=blocuri)
        item["raspuns"] = r.text.strip()
        item["stare"] = "gata"
    except Exception as e:
        from ai_errors import mesaj_pentru_utilizator
        item["raspuns"] = mesaj_pentru_utilizator(e)
        item["stare"] = "eroare"
    item["ver"] = ses.schimbat(s)


# ── pregătirea: fișa și calibrarea ──────────────────────────────────────────

SISTEM_FISA = """Pregătești un consultant TotalSoft pentru o ședință cu un client. Faci o fișă \
scurtă a firmei, doar din informații publice găsite cu căutarea web. Reguli: fiecare cifră are \
anul și sursa (URL); ce nu e public apare „nepublicat”, nu estimat; nu amesteca firme cu nume \
asemănătoare (verifică țara și domeniul). Fișa o citește doar consultantul."""


async def fisa_partener(nume: str, tara: str, domeniu: str, model: str) -> dict:
    an = date.today().year
    instr = f"""Firma: {nume}{' (' + tara + ')' if tara else ''}. Domeniul indicat: {domeniu or 'necunoscut'}.

Caută pe web și completează fișa:
- nume_oficial: denumirea juridică găsită;
- pe_scurt: 3–6 puncte (ce face, de când, unde, mărime, grup din care face parte);
- investitii: investițiile anunțate în {an - 1}–{an} (fabrici, linii noi, achiziții, digitalizare, ERP), \
fiecare cu anul și sursa;
- cifre: cifra de afaceri, profitul net, numărul de angajați (și alți indicatori publici) pe ultimii \
ani disponibili, cu anul și sursa; ce nu e public: valoarea „nepublicat”. La firmele din România \
indicatorii din bilanț sunt publici (Ministerul Finanțelor și site-urile care îi preiau); la firmele \
turcești nelistate, de regulă nu sunt;
- de_spus: 3–5 puncte pe care consultantul le poate spune clientului în deschidere (fapte publice \
recente, nu complimente goale);
- surse: paginile folosite (titlu și URL);
- observatii: ce n-ai putut verifica.
Textele în română."""
    unelte = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 8}]
    try:
        r = await _apel(None, instr, max_tokens=16000, efort="medium", system=SISTEM_FISA,
                        model_ales=model, unelte=unelte, schema=SCHEMA_FISA)
    except Exception as e:
        # dacă API-ul nu acceptă schema împreună cu uneltele, cerem JSON în text
        if "format" not in str(e).lower() and "output_config" not in str(e).lower():
            raise
        r = await _apel(None, instr + "\n\nRăspunde DOAR cu JSON-ul fișei.", max_tokens=16000, efort="medium",
                        system=SISTEM_FISA, model_ales=model, unelte=unelte)
    fisa = _json(r.text)
    fisa["generat_la"] = date.today().isoformat()
    fisa["model"] = model
    fisa["cost_usd"] = round(r.cost_usd, 3)
    return fisa


async def calibreaza(subiect: str, domeniu: str, fisa: dict | None, context_titluri: list[str],
                     model: str) -> list[dict]:
    from pipelines.scop_core_pipeline import catalog_scop_core
    try:
        cat = catalog_scop_core()
    except Exception:
        cat = {}
    core = "\n".join(f"- {x.get('titlu')}: {x.get('scop', '')}" for x in cat.get("core", [])) or "(indisponibil)"
    adiacente = [x for x in cat.get("adiacente", []) if not domeniu or domeniu in (x.get("verticale") or [])
                 or not x.get("verticale")]
    adi = "\n".join(f"- {x.get('denumire')}" for x in adiacente[:40]) or "(niciunul)"
    instr = f"""Propune agenda unei ședințe de analiză Charisma ERP.
Subiectul ședinței: {subiect or '—'}
Domeniul (verticala): {domeniu or '—'}
Fișa partenerului: {'; '.join((fisa or {}).get('pe_scurt', [])[:6]) or '—'}
Documente anterioare bifate: {'; '.join(context_titluri[:10]) or '—'}

Standardul Charisma CORE (secțiunile):
{core}

Subiecte adiacente folosite la proiectele din această verticală:
{adi}

Întoarce 6–12 subiecte de discutat, în ordinea firească a ședinței, fiecare cu un titlu scurt, \
motivul într-o propoziție și sursa (CORE, domeniu, fisa sau context). Nu inventa module."""
    r = await _apel(None, instr, max_tokens=6000, efort="low", system=SISTEM, model_ales=model,
                    schema=SCHEMA_CALIBRARE)
    return [x for x in _json(r.text).get("subiecte", []) if x.get("titlu")][:12]


# ── după ședință ────────────────────────────────────────────────────────────

async def verifica_sensul(s: dict, text: str) -> list[dict]:
    instr = (f"=== TRANSCRIEREA FINALĂ ===\n{text}\n\n=== CE AI DE FĂCUT ===\n"
             "Găsește locurile unde transcrierea automată nu are sens în context — un cuvânt auzit greșit "
             "(cifre, negații, nume, termeni Charisma din glosar). Pentru fiecare: ora (hh:mm:ss), ce s-a "
             "transcris, propunerea ta și motivul. Cel mult 15, doar cele sigure. Propunerea e o deducție: "
             "nu o prezenta ca fapt.")
    r = await _apel(s, instr, max_tokens=6000, efort="low", system=SISTEM, model_ales=s["setari"]["model_doc"],
                    schema=SCHEMA_SENS)
    locuri = []
    for x in (_json(r.text).get("locuri") or [])[:15]:
        locuri.append({"tip": "sens", "ms": tr.din_hms(x.get("ora", "")) or 0, "v": "",
                       "auzit": x.get("auzit", ""), "text": f"{x.get('propunere', '')} [DEDUCȚIE] — {x.get('motiv', '')}"})
    return locuri


async def compara_minutele(s: dict, minuta_asistent: str, minuta_vtt: str) -> dict:
    instr = (f"=== MINUTA DIN ASISTENT MINUTĂ ===\n{minuta_asistent}\n\n=== MINUTA DIN VTT-UL TEAMS ===\n{minuta_vtt}\n\n"
             "=== CE AI DE FĂCUT ===\nAceeași ședință, două minute: una scrisă din transcrierea Asistentului "
             "(Soniox), una din transcrierea Teams. Compară-le pe conținut: ce are doar una dintre ele "
             "(decizii, acțiuni, cerințe, puncte deschise), unde spun lucruri diferite despre același subiect, "
             "ce nume și cifre diferă. Pentru fiecare diferență spune ce pare corect și de ce, dacă se poate "
             "deduce. Rezumatul și verdictul în 2–4 propoziții. Totul în română.")
    r = await _apel(s, instr, max_tokens=10000, efort="medium", system=SISTEM, model_ales=s["setari"]["model_doc"],
                    schema=SCHEMA_COMPARA)
    rezultat = _json(r.text)
    rezultat["cost_usd"] = round(r.cost_usd, 3)
    return rezultat


def porneste_in_fundal(coro) -> asyncio.Task:
    """O sarcină care trăiește după răspunsul cererii; referința o ține vie."""
    task = asyncio.get_running_loop().create_task(coro)
    _sarcini.add(task)
    task.add_done_callback(_sarcini.discard)
    return task


_sarcini: set[asyncio.Task] = set()
