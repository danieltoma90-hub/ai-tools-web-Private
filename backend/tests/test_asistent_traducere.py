# -*- coding: utf-8 -*-
"""Reparațiile din 18.12 pentru testele de traducere: traducerile întârziate ajung pe server,
asistentul se poate opri (doar transcriere și traducere), detecția sfârșitului de frază e
opțională, iar ședințele vechi primesc setările noi cu valorile implicite."""
from asistent import ai
from asistent import final as fin
from asistent import sesiune as ses


def _sesiune(**setari):
    s = ses.noua("daniel.toma@totalsoft.ro", {"id": "ornek", "nume": "Örnek Gıda"}, "Proba", setari=setari)
    s["stare"] = "live"
    ses.inregistreaza(s, [])
    return s


def _seg(n, start, text, limba="tr", v="V1"):
    return {"n": n, "v": v, "start": start, "end": start + 3000, "limba": limba, "text": text}


def test_setarile_vechi_primesc_valorile_noi():
    vechi = {k: v for k, v in ses.setari_implicite().items() if k not in ("asistent_activ", "detectie_final_fraza")}
    rez = ses.curata_setari({"asistent_activ": 0}, vechi)
    assert rez["asistent_activ"] is False
    assert rez["detectie_final_fraza"] is False


def test_traducerea_intarziata_ajunge_la_fraza_ei():
    s = _sesiune()
    ses.adauga_segmente(s, [_seg(1, 0, "Merhaba, bugün onay akışını konuşacağız."), _seg(2, 4000, "Notez.", "ro", "V2")])
    ses.aplica_evenimente(s, [{"id": "t1", "tip": "traducere", "n": 1, "trad": "Bună ziua, azi discutăm fluxul."}])
    assert ses.segmente(s)[0]["trad"] == "Bună ziua, azi discutăm fluxul."
    assert ses.segmente(s)[1].get("trad", "") == ""
    assert ses.runtime(s)["seg_murdar"] is True
    ses.uita(s["id"])


def test_asistentul_oprit_nu_mai_scaneaza(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    s = _sesiune(asistent_activ=False)
    ses.adauga_segmente(s, [_seg(1, 0, " ".join(["kelime"] * 200))])
    assert ai.scanare_datorata(s, 100_000) is None
    # pornit din antetul ședinței: scanarea devine din nou datorată
    ses.aplica_evenimente(s, [{"id": "a1", "tip": "setari", "setari": {"asistent_activ": True}}])
    assert ai.scanare_datorata(s, 100_000) == "rutina"
    ses.uita(s["id"])


def test_detectia_sfarsitului_de_fraza_doar_live_si_doar_cand_e_ceruta():
    s = _sesiune()
    assert "enable_endpoint_detection" not in fin.config_soniox(s, cu_traducere=True, live=True)
    s["setari"]["detectie_final_fraza"] = True
    live = fin.config_soniox(s, cu_traducere=True, live=True)
    assert live["enable_endpoint_detection"] is True
    assert live["max_endpoint_delay_ms"] == 1500
    assert live["translation"] == {"type": "one_way", "target_language": "ro"}
    # transcrierea finală (asincronă) nu are detecție de frază
    assert "enable_endpoint_detection" not in fin.config_soniox(s)
    ses.uita(s["id"])
