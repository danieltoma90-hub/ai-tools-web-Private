# -*- coding: utf-8 -*-
"""După ședință: înregistrarea reunită, transcrierea finală, vorbitorii potriviți pe timp și
locurile de verificat. Tot aici, drumul unei înregistrări încărcate (fișier sau VTT).

Transcrierea finală o face Soniox asincron, pe înregistrarea completă: separă vocile mai sigur
decât fluxul live. Etichetele ei („1”, „2”…) se leagă de codurile din ședință (V1, V2…) după cât
au vorbit în același timp, ca numele puse în ședință să treacă pe ea. Dacă Soniox nu e disponibil,
transcrierea finală rămâne cea live, cu o avertizare.
"""
from __future__ import annotations

import asyncio
import logging
import re

from asistent import ai, depozit, soniox
from asistent import sesiune as ses
from asistent import transcriere as tr

logger = logging.getLogger(__name__)


def _cale(s: dict, rest: str) -> str:
    return f"{depozit.cale_sesiune(s['email'], s['id'])}/{rest}"


def config_soniox(s: dict, cu_traducere: bool = False, live: bool = False) -> dict:
    """Configurația Soniox a ședinței. `live` adaugă ce există doar pe fluxul în timp real:
    detecția sfârșitului de frază, dacă e cerută (valorile recomandate de Soniox pentru răspuns
    rapid; documentația spune că scade precizia separării vorbitorilor, de aceea e opțională)."""
    st = s["setari"]
    limbi = [st["limba_start"]] + [l for l in ses.LIMBI if l != st["limba_start"]]
    termeni = list(st.get("glosar") or []) + [p["nume"] for p in st.get("participanti") or []]
    p = s.get("partener") or {}
    general = [{"key": "Domeniu", "value": "ședință de analiză pentru implementarea Charisma ERP"}]
    if p.get("nume"):
        general.append({"key": "Client", "value": p["nume"]})
    if s.get("subiect"):
        general.append({"key": "Subiect", "value": s["subiect"]})
    cfg = soniox.config_transcriere(limbi=limbi, termeni=termeni, general=general,
                                    traducere=st.get("traducere", "") if cu_traducere else "")
    if live and st.get("detectie_final_fraza"):
        cfg.update({"enable_endpoint_detection": True, "endpoint_latency_adjustment_level": 2,
                    "endpoint_sensitivity": 0.3, "max_endpoint_delay_ms": 1500})
    return cfg


def _reuneste_rulare(s: dict, r: int) -> str | None:
    """Bucățile unei rulări (`audio/r<r>-NNNNN.webm`) devin `audio/r<r>.webm`. Întoarce calea."""
    dosar = _cale(s, "audio")
    parti = sorted(i["name"] for i in depozit.listeaza(dosar) if re.fullmatch(rf"r{r}-\d{{5}}\.webm", i.get("name", "")))
    tinta = f"{dosar}/r{r}.webm"
    if not parti:
        return tinta if any(i.get("name") == f"r{r}.webm" for i in depozit.listeaza(dosar)) else None
    date = bytearray()
    for nume in parti:
        bucata = depozit.citeste_bytes(f"{dosar}/{nume}")
        if bucata:
            date += bucata
    if not date:
        return None
    depozit.scrie_bytes(tinta, bytes(date), "audio/webm")
    depozit.sterge([f"{dosar}/{n}" for n in parti])
    for rulare in s["audio"]["rulari"]:
        if rulare["r"] == r:
            rulare["bytes"] = len(date)
            rulare["reunit"] = True
    return tinta


async def _transcrie_rulari(s: dict, la_pas) -> tuple[list[dict], list[str]]:
    """Segmentele finale din toate rulările, cu etichete „r:eticheta”, și avertizările."""
    toate, avertizari = [], []
    rulari = sorted(s["audio"]["rulari"], key=lambda x: x["r"])
    for i, rulare in enumerate(rulari):
        la_pas(f"audio:{i + 1}/{len(rulari)}")
        cale = await asyncio.to_thread(_reuneste_rulare, s, rulare["r"])
        if not cale:
            avertizari.append(f"Bucata {rulare['r']} a înregistrării lipsește din Storage.")
            continue
        url = await asyncio.to_thread(depozit.url_descarcare, cale, 7200)
        la_pas(f"transcriere:{i + 1}/{len(rulari)}")
        tokeni, durata = await soniox.transcrie_complet(url, config_soniox(s), f"{s['id']}-r{rulare['r']}")
        s["cost"]["soniox_asincron_s"] += durata / 1000
        for seg in tr.segmente_din_tokeni(tokeni, decalaj_ms=int(rulare.get("start_ms", 0))):
            seg["v"] = f"{rulare['r']}:{seg['v']}"
            toate.append(seg)
    return toate, avertizari


def _numeroteaza(seg: list[dict]) -> list[dict]:
    seg.sort(key=lambda x: x["start"])
    for i, x in enumerate(seg, 1):
        x["n"] = i
    return seg


def _sursa_estimata(final: list[dict], live: list[dict]) -> None:
    """Sursa (microfon/online) estimată live trece pe segmentele finale care se suprapun."""
    for f in final:
        best, timp = "", 0
        for l in live:
            if l.get("sursa") and l["end"] > f["start"] and l["start"] < f["end"]:
                t = min(l["end"], f["end"]) - max(l["start"], f["start"])
                if t > timp:
                    best, timp = l["sursa"], t
        f["sursa"] = best


async def finalizeaza(s: dict, la_pas=lambda pas: None) -> dict:
    """Încheierea ședinței: transcrierea finală, vorbitorii, locurile de verificat."""
    live = list(ses.segmente(s))
    avertizari: list[str] = []
    final_existent = await asyncio.to_thread(depozit.citeste_json, _cale(s, "final.json")) or {}
    sursa_finala = "live"

    if s["sursa"] in ("fisier", "vtt") and final_existent.get("segmente"):
        final = final_existent["segmente"]
        sursa_finala = final_existent.get("sursa", s["sursa"])
    elif s["sursa"] == "live" and s["audio"]["rulari"] and soniox.configurat():
        try:
            brute, avertizari = await _transcrie_rulari(s, la_pas)
            if brute:
                harta = tr.potriveste_vorbitori(brute, live)
                for x in brute:
                    x["v"] = harta.get(x["v"], x["v"])
                final = _numeroteaza(brute)
                _sursa_estimata(final, live)
                sursa_finala = "soniox"
            else:
                final = live
                avertizari.append("Înregistrarea nu s-a putut citi; minuta se scrie din transcrierea live.")
        except Exception as e:
            logger.warning("asistent: transcrierea finală a eșuat (%s): %s", s["id"], e)
            final = live
            avertizari.append(f"Transcrierea finală a eșuat ({e}); minuta se scrie din transcrierea live.")
    else:
        final = live
        if s["sursa"] == "live":
            avertizari.append("Transcrierea finală nu s-a putut face (fără înregistrare sau fără Soniox); "
                              "se folosește transcrierea live.")

    for x in final:
        ses.vorbitor(s, x["v"])
    coduri_live = {x["v"] for x in live}
    noi = sorted({x["v"] for x in final} - coduri_live)

    la_pas("verificari")
    de_verificat = tr.locuri_nesigure(final) + tr.suprapuneri(live or final)
    if s["setari"].get("verificare_sens", True) and ai.claude_configurat() and final:
        try:
            text = tr.text_transcriere(final, ses.nume_coduri(s))
            de_verificat += await ai.verifica_sensul(s, text)
        except Exception as e:
            avertizari.append(f"Verificarea sensului nu s-a putut face: {e}")
    de_verificat.sort(key=lambda x: x.get("ms", 0))

    durata = max([s.get("durata_ms", 0)] + [x["end"] for x in final]) if final else s.get("durata_ms", 0)
    s["durata_ms"] = durata
    intervale = tr.intervale_subiecte(s["treceri"], durata)
    rezultat = {"segmente": final, "de_verificat": de_verificat, "intervale": intervale, "sursa": sursa_finala,
                "avertizari": avertizari, "coduri_noi": noi}
    await asyncio.to_thread(depozit.scrie_json, _cale(s, "final.json"), rezultat)

    numar = {t: sum(1 for i in s["pentru_minuta"] if i["tip"] == t) for t in ("decizie", "actiune", "deschis")}
    s["final"] = {"stare": "gata", "eroare": "", "avertizari": avertizari, "sursa": sursa_finala,
                  "decizii": numar["decizie"], "actiuni": numar["actiune"],
                  "deschise": numar["deschis"] + sum(1 for t in s["agenda"] if t["id"] not in intervale),
                  "de_verificat": len(de_verificat)}
    s["stare"] = "finala"
    ses.schimbat(s)
    return rezultat


async def proceseaza_inregistrare(s: dict, tip: str, la_pas=lambda pas: None) -> dict:
    """O ședință înregistrată, încărcată ca fișier: transcrierea ei devine transcrierea finală,
    gata de redat ca live sau de trecut direct la „După ședință”."""
    if tip == "vtt":
        date = await asyncio.to_thread(depozit.citeste_bytes, _cale(s, "audio/sursa.vtt"))
        if not date:
            raise ValueError("Fișierul VTT încărcat nu mai e în Storage. Reîncarcă-l.")
        seg, nume = tr.segmente_din_vtt(date.decode("utf-8", errors="ignore"), s["setari"]["limba_start"])
        for cod, n in nume.items():
            v = ses.vorbitor(s, cod)
            v["nume"], v["cum"] = n, "din VTT-ul Teams"
        sursa = "vtt"
    else:
        la_pas("transcriere:1/1")
        url = await asyncio.to_thread(depozit.url_descarcare, _cale(s, "audio/r1.webm"), 7200)
        tokeni, durata = await soniox.transcrie_complet(
            url, config_soniox(s, cu_traducere=True), f"{s['id']}-fisier")
        s["cost"]["soniox_asincron_s"] += durata / 1000
        brute = tr.segmente_din_tokeni(tokeni)
        ordine: dict[str, str] = {}
        for x in brute:
            if x["v"] not in ordine:
                ordine[x["v"]] = f"V{len(ordine) + 1}"
            x["v"] = ordine[x["v"]]
        seg = _numeroteaza(brute)
        sursa = "soniox"
    if not seg:
        raise ValueError("Înregistrarea nu conține vorbire recunoscută.")
    for x in seg:
        ses.vorbitor(s, x["v"])
    s["durata_ms"] = max(x["end"] for x in seg)
    s["sursa"] = "vtt" if tip == "vtt" else "fisier"
    s["stare"] = "transcrisa"
    rezultat = {"segmente": seg, "de_verificat": [], "intervale": {}, "sursa": sursa, "avertizari": [], "coduri_noi": []}
    await asyncio.to_thread(depozit.scrie_json, _cale(s, "final.json"), rezultat)
    ses.schimbat(s)
    return rezultat
