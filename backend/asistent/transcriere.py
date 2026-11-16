# -*- coding: utf-8 -*-
"""Transcrierea, ca date: tokenii Soniox → cuvinte → segmente, vorbitorii potriviți pe timp,
locurile de verificat și textul din care se scrie minuta. Funcții pure, fără rețea.

Un segment e o frază sau o intervenție a unui singur vorbitor:
  {"n": int, "v": "V1", "start": ms, "end": ms, "limba": "tr", "text": "...",
   "trad": "...", "nesigure": [[început, sfârșit, încredere], ...], "sursa": "microfon"|"online"|""}
`nesigure` dă pozițiile (în caractere, în `text`) cuvintelor de care motorul nu e sigur.
"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict

PRAG_NESIGUR = 0.55          # sub această încredere, cuvântul e subliniat și intră la verificat
PAUZA_SEGMENT_MS = 1200      # o pauză mai lungă începe un segment nou
MAX_SEGMENT_MS = 25000       # după atât, segmentul se închide la primul final de propoziție
FINAL_PROPOZITIE = (".", "?", "!", "…")


def hms(ms: int | float) -> str:
    s = max(0, int(ms // 1000))
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def din_hms(text: str) -> int | None:
    """„00:12:05” sau „12:05” → milisecunde; None dacă nu e o oră."""
    m = re.fullmatch(r"\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*", text or "")
    if not m:
        return None
    h, mi, s = int(m.group(1) or 0), int(m.group(2)), int(m.group(3))
    return ((h * 60 + mi) * 60 + s) * 1000


# ── tokeni → cuvinte → segmente ─────────────────────────────────────────────

def cuvinte_din_tokeni(tokeni: list[dict], decalaj_ms: int = 0) -> list[dict]:
    """Soniox dă bucăți de cuvânt („Hel”, „lo”); un cuvânt nou începe cu spațiu sau cu alt
    vorbitor. Traducerile și marcajele („<fin>”) nu sunt vorbire și se sar.
    Încrederea cuvântului e cea mai mică dintre ale bucăților lui."""
    cuvinte: list[dict] = []
    for t in tokeni:
        if t.get("translation_status") == "translation":
            # traducerea vine după bucata de vorbire pe care o traduce, fără ore proprii
            if cuvinte:
                cuvinte[-1]["trad"] = cuvinte[-1].get("trad", "") + (t.get("text") or "")
            continue
        if t.get("is_audio_event"):
            continue
        text = t.get("text") or ""
        if not text.strip() or text.strip() in ("<fin>", "<end>"):
            continue
        start = int(t.get("start_ms") or 0) + decalaj_ms
        end = int(t.get("end_ms") or t.get("start_ms") or 0) + decalaj_ms
        conf = t.get("confidence")
        conf = 1.0 if conf is None else float(conf)
        spk = str(t.get("speaker") or "")
        limba = str(t.get("language") or "")
        ultim = cuvinte[-1] if cuvinte else None
        if ultim is None or text[0].isspace() or spk != ultim["v"]:
            cuvinte.append({"text": text.strip(), "start": start, "end": end, "conf": conf,
                            "v": spk, "limba": limba})
        else:
            ultim["text"] += text
            ultim["end"] = max(ultim["end"], end)
            ultim["conf"] = min(ultim["conf"], conf)
    return cuvinte


def segmente_din_cuvinte(cuvinte: list[dict], *, prag: float = PRAG_NESIGUR) -> list[dict]:
    """Grupează cuvintele în segmente: alt vorbitor, o pauză lungă sau o frază prea lungă
    încheiată cu punct încep un segment nou."""
    segmente: list[dict] = []
    curent: list[dict] = []

    def inchide() -> None:
        if not curent:
            return
        text, nesigure, poz = "", [], 0
        for i, c in enumerate(curent):
            if i:
                text += " "
                poz += 1
            if c["conf"] < prag:
                nesigure.append([poz, poz + len(c["text"]), round(c["conf"], 2)])
            text += c["text"]
            poz += len(c["text"])
        limbi = Counter(c["limba"] for c in curent if c["limba"])
        trad = " ".join("".join(c.get("trad", "") for c in curent).split())
        segmente.append({
            "n": len(segmente) + 1, "v": curent[0]["v"], "start": curent[0]["start"],
            "end": curent[-1]["end"], "limba": limbi.most_common(1)[0][0] if limbi else "",
            "text": text, "trad": trad, "nesigure": nesigure, "sursa": "",
        })
        curent.clear()

    for c in cuvinte:
        if curent:
            ultim = curent[-1]
            durata = c["end"] - curent[0]["start"]
            if (c["v"] != ultim["v"]
                    or c["start"] - ultim["end"] >= PAUZA_SEGMENT_MS
                    or (durata >= MAX_SEGMENT_MS and ultim["text"].endswith(FINAL_PROPOZITIE))
                    or durata >= 2 * MAX_SEGMENT_MS):
                inchide()
        curent.append(c)
    inchide()
    return segmente


def segmente_din_tokeni(tokeni: list[dict], decalaj_ms: int = 0) -> list[dict]:
    return segmente_din_cuvinte(cuvinte_din_tokeni(tokeni, decalaj_ms))


# ── vorbitori ───────────────────────────────────────────────────────────────

def _suprapunere(a0: int, a1: int, b0: int, b1: int) -> int:
    return max(0, min(a1, b1) - max(a0, b0))


def potriveste_vorbitori(final: list[dict], live: list[dict]) -> dict[str, str]:
    """Eticheta vorbitorului din transcrierea finală („1”, „2”…) → codul din ședință („V1”…).

    Se potrivesc pe timp: pentru fiecare pereche, cât au vorbit în același timp. Perechile cu cea
    mai mare suprapunere se leagă primele, fiecare cod o singură dată; o etichetă care nu se
    suprapune nici cu o treime din vorbitul ei cu vreun cod rămas primește un cod nou.
    """
    durata: dict[str, int] = defaultdict(int)
    prima: dict[str, int] = {}
    comun: dict[tuple[str, str], int] = defaultdict(int)
    for f in final:
        et = f["v"]
        durata[et] += max(0, f["end"] - f["start"])
        prima.setdefault(et, f["start"])
        for l in live:
            if l["end"] < f["start"] or l["start"] > f["end"]:
                continue
            comun[(et, l["v"])] += _suprapunere(f["start"], f["end"], l["start"], l["end"])

    rezultat: dict[str, str] = {}
    folosite: set[str] = set()
    for (et, cod), timp in sorted(comun.items(), key=lambda kv: -kv[1]):
        if et in rezultat or cod in folosite or timp < durata[et] / 3:
            continue
        rezultat[et] = cod
        folosite.add(cod)

    coduri = {l["v"] for l in live} | folosite
    urmator = 1 + max((int(c[1:]) for c in coduri if re.fullmatch(r"V\d+", c)), default=0)
    for et in sorted(prima, key=prima.get):
        if et not in rezultat:
            rezultat[et] = f"V{urmator}"
            urmator += 1
    return rezultat


def statistici_vorbitori(segmente: list[dict]) -> dict[str, dict]:
    """Pe cod: numărul de intervenții, prima apariție și sursa estimată (majoritară)."""
    st: dict[str, dict] = {}
    surse: dict[str, Counter] = defaultdict(Counter)
    for s in segmente:
        d = st.setdefault(s["v"], {"n": 0, "prima_ms": s["start"], "sursa": ""})
        d["n"] += 1
        d["prima_ms"] = min(d["prima_ms"], s["start"])
        if s.get("sursa"):
            surse[s["v"]][s["sursa"]] += 1
    for cod, c in surse.items():
        st[cod]["sursa"] = c.most_common(1)[0][0]
    return st


# ── locurile de verificat ───────────────────────────────────────────────────

def locuri_nesigure(segmente: list[dict], maxim: int = 80) -> list[dict]:
    """Un loc pentru fiecare segment cu cuvinte nesigure, cu cuvintele și contextul lor."""
    locuri = []
    for s in segmente:
        if not s.get("nesigure"):
            continue
        cuvinte = [s["text"][a:b] for a, b, _ in s["nesigure"]]
        locuri.append({
            "tip": "motor", "ms": s["start"], "v": s["v"],
            "auzit": ", ".join(f"„{c}”" for c in cuvinte),
            "text": s["text"][:220],
            "incredere": min(c for _, _, c in s["nesigure"]),
        })
    locuri.sort(key=lambda l: l["incredere"])
    return sorted(locuri[:maxim], key=lambda l: l["ms"])


def suprapuneri(segmente: list[dict], prag_ms: int = 400) -> list[dict]:
    """Locurile unde doi vorbitori par să vorbească deodată: un segment începe înainte să se
    termine cel de dinainte, al altui vorbitor."""
    locuri = []
    ord_ = sorted(segmente, key=lambda s: s["start"])
    for a, b in zip(ord_, ord_[1:]):
        if a["v"] != b["v"] and b["start"] < a["end"] - prag_ms:
            locuri.append({"tip": "suprapunere", "ms": b["start"], "v": f"{a['v']}+{b['v']}",
                           "auzit": "", "text": f"{a['v']} și {b['v']} vorbesc în același timp."})
    return locuri


# ── agenda ──────────────────────────────────────────────────────────────────

def intervale_subiecte(treceri: list[dict], sfarsit_ms: int) -> dict[str, list[list[int]]]:
    """Din trecerile între subiecte ({"subiect", "ms"}), intervalele fiecărui subiect."""
    rezultat: dict[str, list[list[int]]] = defaultdict(list)
    ordonate = sorted((t for t in treceri if t.get("subiect")), key=lambda t: t["ms"])
    for t, urm in zip(ordonate, ordonate[1:] + [None]):
        capat = urm["ms"] if urm else sfarsit_ms
        if capat > t["ms"]:
            interv = rezultat[t["subiect"]]
            if interv and interv[-1][1] == t["ms"]:
                interv[-1][1] = capat
            else:
                interv.append([t["ms"], capat])
    return dict(rezultat)


# ── VTT (Teams) ─────────────────────────────────────────────────────────────

_ORA_VTT = re.compile(r"(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})")


def _ms_vtt(h, m, s, f) -> int:
    return ((int((h or "0:")[:-1] or 0) * 60 + int(m)) * 60 + int(s)) * 1000 + int(f)


def citeste_vtt(text: str) -> list[dict]:
    """Replicile unui VTT Teams: {"start", "end", "nume", "text"}; numele din <v Nume>."""
    replici: list[dict] = []
    curent: dict | None = None
    for linie in text.replace("\r", "").split("\n"):
        linie = linie.strip()
        m = _ORA_VTT.search(linie)
        if m:
            g = m.groups()
            curent = {"start": _ms_vtt(*g[:4]), "end": _ms_vtt(*g[4:]), "nume": "", "text": ""}
            replici.append(curent)
            continue
        if not linie or curent is None or linie == "WEBVTT" or linie.startswith("NOTE"):
            if not linie:
                curent = None
            continue
        v = re.match(r"<v\s+([^>]+)>(.*?)(</v>)?$", linie)
        if v:
            curent["nume"] = v.group(1).strip()
            linie = v.group(2)
        linie = re.sub(r"</?[^>]+>", "", linie).strip()
        if linie:
            curent["text"] = f"{curent['text']} {linie}".strip()
    return [r for r in replici if r["text"]]


_SEMNE = {
    "tr": (set("ışğİ"), {"ve", "bir", "bu", "için", "mı", "mi", "de", "da", "ne", "var", "yok", "olarak",
                          "ile", "çok", "evet", "hayır", "şimdi", "bizim", "biz", "gibi", "olacak"}),
    "ro": (set("ăâîșțş"), {"și", "este", "nu", "care", "pentru", "cu", "la", "sunt", "acest", "această",
                            "dar", "că", "să", "mai", "pe", "din", "avem", "trebuie", "da"}),
    "en": (set(), {"the", "and", "is", "to", "of", "we", "let", "for", "with", "this", "that", "are",
                   "you", "it", "on", "be", "have", "will", "can", "yes"}),
}


def ghiceste_limba(text: str) -> str:
    """Limba unei fraze fără etichetă (VTT-ul Teams nu o are): literele specifice și cuvintele
    uzuale din turcă, română și engleză. "" dacă nu se poate spune."""
    t = (text or "").lower()
    cuvinte = re.findall(r"[a-zăâîșțşıçğöü]+", t)
    if not cuvinte:
        return ""
    scor = {}
    for limba, (litere, uzuale) in _SEMNE.items():
        scor[limba] = 3 * sum(1 for ch in t if ch in litere) + sum(1 for w in cuvinte if w in uzuale)
    limba, maxim = max(scor.items(), key=lambda kv: kv[1])
    return limba if maxim >= 2 or (maxim >= 1 and len(cuvinte) <= 4) else ""


def segmente_din_vtt(text: str, limba: str = "") -> tuple[list[dict], dict[str, str]]:
    """Un VTT ca transcriere a ședinței: segmentele (cu coduri V1, V2… în ordinea apariției)
    și numele din Teams pentru fiecare cod. VTT-ul nu are încrederea pe cuvânt."""
    coduri: dict[str, str] = {}
    segmente = []
    for r in citeste_vtt(text):
        cheie = r["nume"] or "?"
        if cheie not in coduri:
            coduri[cheie] = f"V{len(coduri) + 1}"
        segmente.append({"n": len(segmente) + 1, "v": coduri[cheie], "start": r["start"], "end": r["end"],
                         "limba": ghiceste_limba(r["text"]) or limba, "text": r["text"], "nesigure": [], "sursa": ""})
    nume = {cod: n for n, cod in coduri.items() if n != "?"}
    return segmente, nume


# Literele care nu se descompun prin NFKD și s-ar pierde: i-ul turcesc fără punct („Gıda”) etc.
_LITERE = str.maketrans({"ı": "i", "ß": "ss", "ø": "o", "æ": "ae", "đ": "d", "ł": "l", "œ": "oe"})


def fara_diacritice(text: str) -> str:
    """Litere mici, fără diacritice, cu literele turcești și românești păstrate ca litere."""
    t = (text or "").lower().translate(_LITERE)
    return unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode()


def _cuvinte_normalizate(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]{3,}", fara_diacritice(text))}


def nume_din_vtt(segmente: list[dict], replici: list[dict]) -> dict[str, dict]:
    """Numele din VTT-ul Teams pentru codurile noastre, potrivite după text (înregistrările nu
    pornesc la aceeași secundă, deci timpul nu ajută). Întoarce cod → {"nume", "voturi"}."""
    voturi: dict[str, Counter] = defaultdict(Counter)
    seg_cuv = [(s["v"], _cuvinte_normalizate(s["text"])) for s in segmente]
    for r in replici:
        if not r.get("nume"):
            continue
        rc = _cuvinte_normalizate(r["text"])
        if len(rc) < 3:
            continue
        cel_mai_bun, scor = None, 0.0
        for cod, sc in seg_cuv:
            if not sc:
                continue
            j = len(rc & sc) / len(rc | sc)
            if j > scor:
                cel_mai_bun, scor = cod, j
        if cel_mai_bun and scor >= 0.3:
            voturi[cel_mai_bun][r["nume"]] += 1
    rezultat = {}
    for cod, c in voturi.items():
        nume, n = c.most_common(1)[0]
        if n >= 2 and n >= sum(c.values()) / 2:
            rezultat[cod] = {"nume": nume, "voturi": n}
    return rezultat


# ── textul pentru minută și pentru asistent ─────────────────────────────────

def eticheta(cod: str, nume: dict[str, str]) -> str:
    n = (nume or {}).get(cod, "").strip()
    if n:
        return n
    m = re.fullmatch(r"V(\d+)", cod or "")
    return f"Vorbitor {m.group(1)}" if m else (cod or "Vorbitor")


def text_transcriere(segmente: list[dict], nume: dict[str, str], *, treceri: list[dict] | None = None,
                     titluri: dict[str, str] | None = None, cu_limba: bool = False) -> str:
    """„[hh:mm:ss] Nume: text”, cu intervențiile consecutive ale aceluiași vorbitor unite și
    liniile „— Subiect: X, de la hh:mm:ss —” la fiecare trecere din agendă."""
    linii: list[str] = []
    treceri = sorted(treceri or [], key=lambda t: t["ms"])
    ti = 0
    ultim_v, bloc = None, None
    for s in sorted(segmente, key=lambda s: s["start"]):
        while ti < len(treceri) and treceri[ti]["ms"] <= s["start"]:
            t = treceri[ti]
            titlu = (titluri or {}).get(t.get("subiect", ""), t.get("subiect", ""))
            if bloc:
                linii.append(bloc)
                bloc = None
            linii.append(f"— Subiect: {titlu}, de la {hms(t['ms'])} —")
            ultim_v = None
            ti += 1
        limba = f" ({s['limba']})" if cu_limba and s.get("limba") else ""
        if s["v"] == ultim_v and bloc:
            bloc += " " + s["text"]
        else:
            if bloc:
                linii.append(bloc)
            bloc = f"[{hms(s['start'])}] {eticheta(s['v'], nume)}{limba}: {s['text']}"
            ultim_v = s["v"]
    if bloc:
        linii.append(bloc)
    return "\n".join(linii)


def numar_cuvinte(segmente: list[dict]) -> int:
    return sum(len(s.get("text", "").split()) for s in segmente)
