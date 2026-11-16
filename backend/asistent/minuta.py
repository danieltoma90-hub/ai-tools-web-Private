# -*- coding: utf-8 -*-
"""Minuta F.05 / Fit-Gap din ședința Asistentului.

Formatul și prompturile sunt cele ale modulului Minută (`pipelines/minuta_pipeline.py`), folosite
fără modificări. Așa, o minută scrisă din transcrierea Asistentului și una scrisă din VTT-ul Teams
diferă doar prin transcriere, deci comparația lor e corectă. Peste ele vin regulile Asistentului:
codurile de vorbitor, agenda din ședință și lista „Pentru minută”. Modelul ales pentru minută
(Opus sau Fable) se impune prin `claude.cu_model`.
"""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

import claude
from asistent import transcriere as tr

TIPURI_MINUTA = {"decizie": "Decizie", "actiune": "Acțiune", "deschis": "Punct deschis", "moment": "Moment marcat"}


def reguli_asistent(agenda: list[dict], intervale: dict, agenda_capitole: bool, limba: str) -> str:
    reguli = [
        "REGULI SUPLIMENTARE (transcriere din Asistent Minută):",
        "- Vorbitorii fără nume apar ca „Vorbitor N”. Păstrează-i așa; nu ghici nume.",
        "- Liniile „— Subiect: X, de la hh:mm:ss —” marchează subiectul din agenda ședinței.",
        "- Notițele echipei conțin lista „Pentru minută”, notată în timpul ședinței: deciziile, acțiunile "
        "și punctele deschise din ea trebuie să apară în minută, la locul lor.",
    ]
    if agenda_capitole and agenda:
        ordine = []
        for t in agenda:
            discutat = t["id"] in intervale
            ordine.append(f"  {len(ordine) + 1}. {t['titlu']}" + ("" if discutat else " (nediscutat)"))
        reguli.append("- Capitolele minutei urmează subiectele din agendă, în această ordine:\n" + "\n".join(ordine)
                      + "\n  Pune la fiecare subiect tot ce s-a spus despre el, chiar dacă discuția a revenit la el "
                        "mai târziu. Subiectele nediscutate trec la punctele rămase deschise.")
    if limba == "en":
        reguli.append("- The minutes are written in English, as the other rules say.")
    return "\n".join(reguli)


def notite_din(s: dict) -> str:
    """Lista „Pentru minută” și momentele marcate, ca notițe ale echipei."""
    linii = []
    for it in sorted(s.get("pentru_minuta") or [], key=lambda i: i.get("ms", 0)):
        if it.get("text"):
            linii.append(f"[{tr.hms(it.get('ms', 0))}] {TIPURI_MINUTA.get(it.get('tip'), 'Notă')}: {it['text']}")
    return "\n".join(linii)


async def genereaza(
    s: dict, text_transcriere: str, *, context_text: str, optiuni: dict, agenda_capitole: bool,
    intervale: dict, autor: str, on_step=None,
) -> tuple[Path, str]:
    """(documentul .docx, previzualizarea HTML)."""
    from pipelines import minuta_pipeline as mp

    marcaje, limba = optiuni["marcaje"], optiuni["limba"]
    structura, detaliu = optiuni["structura"], optiuni["detaliu"]
    notite = notite_din(s)
    blocuri_context = []
    if context_text:
        blocuri_context.append(f"---CONTEXT DIN DISCUȚIILE ȘI DOCUMENTELE ANTERIOARE---\n{context_text}")
    p = s.get("partener") or {}
    participanti = (s.get("setari") or {}).get("participanti") or []
    blocuri_context.append("---DATELE ȘEDINȚEI---\n" + "\n".join(filter(None, [
        f"Client: {p.get('nume', '')}", f"Subiect: {s.get('subiect', '')}", f"Data: {s.get('creat', '')[:10]}",
        ("Participanți cunoscuți: " + "; ".join(f"{x['nume']} ({x.get('org', '')})" for x in participanti)) if participanti else "",
    ])))
    if notite:
        blocuri_context.append(f"---NOTIȚELE ECHIPEI DIN ȘEDINȚĂ---\n{notite}")
    context_block = "\n\n".join(blocuri_context)

    extra = mp.build_rules(marcaje, limba, detaliu, notite=bool(notite), inregistrari=1)
    extra = "\n\n".join([extra, reguli_asistent(s.get("agenda") or [], intervale, agenda_capitole, limba)])
    legend = mp.legenda(limba, bool(notite)) if marcaje else None
    text = text_transcriere

    with claude.cu_model(s["setari"]["model_doc"]):
        if on_step:
            on_step("extrageri:0/5")
        await claude.incalzeste_cache(mp._prefix(text, context_block), efort=mp.EFORT)
        if structura == "fitgap":
            meta_raw, fitgap = await mp._cu_raportare([
                mp._extract_metadata(text, context_block, extra),
                mp._extract_fitgap(text, context_block, extra),
            ], on_step)
            data = {
                "meta": mp._meta_din(meta_raw),
                "titlu_minuta": (fitgap.get("title_lines") or [""])[0] if isinstance(fitgap, dict) else "",
                "sectiuni": mp.fitgap_sections(fitgap, limba, legend),
                "pasi_urmatori": [],
                "include_signature": False,
            }
        else:
            sections_tokens = mp.LONG_MAX_TOKENS if detaliu == "complet" else mp.DEFAULT_MAX_TOKENS
            meta_raw, sections, action_raw, profile = await mp._cu_raportare([
                mp._extract_metadata(text, context_block, extra),
                mp._extract_sections(text, context_block, extra, sections_tokens),
                mp._extract_action_items(text, context_block, extra),
                mp._extract_profile(text, context_block, extra),
            ], on_step)
            action_items = action_raw.get("pasi_urmatori", action_raw) if isinstance(action_raw, dict) else action_raw
            sectiuni = list(sections.get("sectiuni", []))
            for parte in (mp._profile_section(profile, limba),):
                if parte:
                    sectiuni.insert(0, parte)
            for parte in (mp._requirements_section(profile, limba), mp._open_points_section(profile, limba)):
                if parte:
                    sectiuni.append(parte)
            context_si_scop = sections.get("context_si_scop")
            if legend:
                context_si_scop = mp.with_legend(context_si_scop, legend)
            data = {
                "meta": mp._meta_din(meta_raw),
                "context_si_scop": context_si_scop,
                "sectiuni": sectiuni,
                "pasi_urmatori": action_items if isinstance(action_items, list) else [],
                "include_signature": False,
            }

    if on_step:
        on_step("building")
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False, mode="w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
        json_path = Path(f.name)
    output_path = Path(tempfile.mktemp(suffix=".docx"))
    try:
        mp.build_minuta(json_path, output_path, template_path=mp.TEMPLATE_PATH, autor=autor)
    finally:
        json_path.unlink(missing_ok=True)
    if limba == "en":
        mp.docx_to_en(output_path)
    return output_path, mp._build_preview_html(data, limba)


def text_docx(cale: Path) -> str:
    """Textul unei minute .docx (paragrafele și tabelele), pentru comparație."""
    from asistent.context_db import extrage
    return extrage(cale)
