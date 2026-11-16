# -*- coding: utf-8 -*-
from asistent import transcriere as tr


def _tok(text, s, e, spk="1", lang="tr", conf=0.95, **kw):
    return {"text": text, "start_ms": s, "end_ms": e, "speaker": spk, "language": lang, "confidence": conf, **kw}


def test_bucatile_de_cuvant_se_unesc_si_incredere_minima():
    tokeni = [_tok("Mer", 0, 100), _tok("haba", 100, 300, conf=0.4), _tok(",", 300, 310),
              _tok(" dün", 400, 600), _tok(" Hello", 700, 900, lang="en", spk="2"),
              {"text": "Salut", "translation_status": "translation", "confidence": 1}, _tok("<fin>", 900, 900)]
    c = tr.cuvinte_din_tokeni(tokeni, decalaj_ms=1000)
    assert [x["text"] for x in c] == ["Merhaba,", "dün", "Hello"]
    assert c[0]["conf"] == 0.4 and c[0]["start"] == 1000 and c[0]["end"] == 1310
    assert c[2]["v"] == "2" and c[2]["limba"] == "en"


def test_segmente_pe_vorbitor_si_pauza_cu_nesigure():
    tokeni = [_tok("Bu", 0, 200), _tok(" bütçe", 200, 500, conf=0.3), _tok(" onaylandı.", 500, 900),
              _tok(" Evet", 3000, 3300),  # pauză lungă → segment nou
              _tok(" OK", 3400, 3600, spk="2", lang="en")]
    seg = tr.segmente_din_tokeni(tokeni)
    assert [(s["v"], s["text"]) for s in seg] == [("1", "Bu bütçe onaylandı."), ("1", "Evet"), ("2", "OK")]
    a, b, _ = seg[0]["nesigure"][0]
    assert seg[0]["text"][a:b] == "bütçe"
    assert seg[2]["limba"] == "en"


def test_potrivirea_vorbitorilor_pe_timp_cu_cod_nou_pentru_necunoscut():
    live = [{"v": "V1", "start": 0, "end": 10000}, {"v": "V2", "start": 10000, "end": 20000}]
    final = [{"v": "1", "start": 500, "end": 9500}, {"v": "2", "start": 10200, "end": 19000},
             {"v": "3", "start": 30000, "end": 32000}]
    assert tr.potriveste_vorbitori(final, live) == {"1": "V1", "2": "V2", "3": "V3"}


def test_un_cod_live_se_foloseste_o_singura_data():
    live = [{"v": "V1", "start": 0, "end": 20000}]
    final = [{"v": "1", "start": 0, "end": 12000}, {"v": "2", "start": 12000, "end": 20000}]
    m = tr.potriveste_vorbitori(final, live)
    assert m["1"] == "V1" and m["2"] == "V2"


def test_intervalele_subiectelor_cu_reveniri():
    treceri = [{"subiect": "a", "ms": 0}, {"subiect": "b", "ms": 100}, {"subiect": "a", "ms": 200}]
    assert tr.intervale_subiecte(treceri, 300) == {"a": [[0, 100], [200, 300]], "b": [[100, 200]]}


VTT = """WEBVTT

1
00:00:01.000 --> 00:00:04.000
<v Dirim Nasuh>Bugün onay akışını konuşacağız.</v>

2
00:00:04.500 --> 00:00:07.000
<v Daniel Toma>Perfect, we start with the approval flow.</v>

3
00:00:07.500 --> 00:00:09.000
<v Dirim Nasuh>Satın alma onayı mobilde olacak mı?</v>
"""


def test_vtt_devine_segmente_cu_nume():
    seg, nume = tr.segmente_din_vtt(VTT, limba="tr")
    assert [s["v"] for s in seg] == ["V1", "V2", "V1"]
    assert [s["limba"] for s in seg] == ["tr", "en", "tr"]  # VTT-ul nu are limba; o ghicim
    assert nume == {"V1": "Dirim Nasuh", "V2": "Daniel Toma"}
    assert seg[1]["start"] == 4500


def test_numele_din_vtt_dupa_text_nu_dupa_timp():
    segmente = [
        {"v": "V2", "start": 90000, "end": 93000, "text": "Bugün onay akışını konuşacağız."},
        {"v": "V1", "start": 94000, "end": 96000, "text": "Perfect, we start with the approval flow."},
        {"v": "V2", "start": 97000, "end": 99000, "text": "Satın alma onayı mobilde olacak mı?"},
    ]
    nume = tr.nume_din_vtt(segmente, tr.citeste_vtt(VTT))
    assert nume["V2"]["nume"] == "Dirim Nasuh"
    assert "V1" not in nume  # un singur vot nu ajunge


def test_textul_pentru_minuta_cu_subiecte_si_vorbitori_nenumiti():
    segmente = [{"v": "V1", "start": 1000, "end": 2000, "text": "Bună ziua."},
                {"v": "V1", "start": 2100, "end": 3000, "text": "Începem."},
                {"v": "V2", "start": 65000, "end": 66000, "text": "Da."}]
    text = tr.text_transcriere(segmente, {"V1": "Daniel Toma"}, treceri=[{"subiect": "t1", "ms": 60000}],
                               titluri={"t1": "Fluxul de aprobare"})
    assert text.splitlines() == [
        "[00:00:01] Daniel Toma: Bună ziua. Începem.",
        "— Subiect: Fluxul de aprobare, de la 00:01:00 —",
        "[00:01:05] Vorbitor 2: Da.",
    ]


def test_locuri_nesigure_si_suprapuneri():
    seg = [{"v": "V1", "start": 0, "end": 5000, "text": "elli bin lira", "nesigure": [[0, 4, 0.3]]},
           {"v": "V2", "start": 4000, "end": 6000, "text": "evet", "nesigure": []}]
    assert tr.locuri_nesigure(seg)[0]["auzit"] == "„elli”"
    assert tr.suprapuneri(seg)[0]["v"] == "V1+V2"


def test_ore():
    assert tr.hms(3_725_000) == "01:02:05"
    assert tr.din_hms("01:02:05") == 3_725_000
    assert tr.din_hms("12:05") == 725_000
    assert tr.din_hms("nu") is None


def test_limba_ghicita_pe_fraze():
    assert tr.ghiceste_limba("Satın alma onayı mobilde olacak mı?") == "tr"
    assert tr.ghiceste_limba("Aprobarea peste cincizeci de mii merge la directorul general și nu se schimbă.") == "ro"
    assert tr.ghiceste_limba("We will start with the approval limits for this flow.") == "en"
    assert tr.ghiceste_limba("") == ""
