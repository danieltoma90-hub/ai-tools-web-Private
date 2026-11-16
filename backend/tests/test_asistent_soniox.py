# -*- coding: utf-8 -*-
"""Soniox, la nivel HTTP: cererile pleacă în forma din documentație, erorile se spun pe înțeles."""
import json

import httpx
import pytest

from asistent import soniox


@pytest.fixture
def fir(monkeypatch):
    stare = {"cereri": [], "raspunsuri": []}

    def handler(request: httpx.Request) -> httpx.Response:
        corp = json.loads(request.content) if request.content else None
        stare["cereri"].append({"metoda": request.method, "url": str(request.url),
                                "auth": request.headers.get("authorization"), "corp": corp})
        status, raspuns = stare["raspunsuri"].pop(0)
        return httpx.Response(status, json=raspuns) if raspuns is not None else httpx.Response(status)

    monkeypatch.setattr(soniox, "_transport", httpx.MockTransport(handler))
    monkeypatch.setenv("SONIOX_API_KEY", "cheie-test")
    monkeypatch.delenv("SONIOX_REGIUNE", raising=False)
    return stare


async def test_cheia_temporara(fir):
    fir["raspunsuri"].append((201, {"api_key": "snx_temp_x", "expires_at": "2026-11-16T20:00:00Z"}))
    r = await soniox.cheie_temporara()
    c = fir["cereri"][0]
    assert c["url"] == "https://api.soniox.com/v1/auth/temporary-api-key"
    assert c["auth"] == "Bearer cheie-test"
    assert c["corp"]["usage_type"] == "transcribe_websocket"
    assert c["corp"]["expires_in_seconds"] == 3600
    assert r == {"api_key": "snx_temp_x", "expira": "2026-11-16T20:00:00Z",
                 "ws_url": "wss://stt-rt.soniox.com/transcribe-websocket", "model": "stt-rt-v6"}


async def test_regiunea_ue(fir, monkeypatch):
    monkeypatch.setenv("SONIOX_REGIUNE", "eu")
    fir["raspunsuri"].append((201, {"api_key": "k", "expires_at": ""}))
    r = await soniox.cheie_temporara()
    assert fir["cereri"][0]["url"].startswith("https://api.eu.soniox.com/v1/")
    assert r["ws_url"] == "wss://stt-rt.eu.soniox.com/transcribe-websocket"


@pytest.mark.parametrize("status,bucata", [(401, "nu e validă"), (402, "Creditul Soniox"), (429, "prea multe")])
async def test_soniox_erori_pe_inteles(fir, status, bucata):
    fir["raspunsuri"].append((status, {"status_code": status, "error_type": "x", "message": "m"}))
    with pytest.raises(soniox.EroareSoniox) as e:
        await soniox.cheie_temporara()
    assert bucata in str(e.value)


async def test_fara_cheie_mesaj_de_configurare(monkeypatch):
    monkeypatch.delenv("SONIOX_API_KEY", raising=False)
    with pytest.raises(soniox.SonioxNeconfigurat) as e:
        await soniox.cheie_temporara()
    assert "SONIOX_API_KEY" in str(e.value)


async def test_transcrierea_asincrona_completa_si_stearsa(fir, monkeypatch):
    async def fara_asteptare(_):
        return None
    monkeypatch.setattr(soniox.asyncio, "sleep", fara_asteptare)
    tokeni = [{"text": "Merhaba", "start_ms": 0, "end_ms": 400, "confidence": 0.9, "speaker": "1", "language": "tr"}]
    fir["raspunsuri"] += [
        (201, {"id": "t1", "status": "queued"}),
        (200, {"id": "t1", "status": "processing"}),
        (200, {"id": "t1", "status": "completed", "audio_duration_ms": 61000}),
        (200, {"id": "t1", "text": "Merhaba", "tokens": tokeni}),
        (204, None),
    ]
    cfg = soniox.config_transcriere(limbi=["tr", "en", "ro"], termeni=["Charisma"], traducere="")
    rezultat, durata = await soniox.transcrie_complet("https://x/a.webm", cfg, "ref")
    assert rezultat == tokeni and durata == 61000
    creare = fir["cereri"][0]
    assert creare["url"] == "https://api.soniox.com/v1/transcriptions"
    assert creare["corp"]["model"] == "stt-async-v6"
    assert creare["corp"]["audio_url"] == "https://x/a.webm"
    assert creare["corp"]["enable_speaker_diarization"] is True
    assert creare["corp"]["enable_language_identification"] is True
    assert creare["corp"]["language_hints"] == ["tr", "en", "ro"]
    assert creare["corp"]["context"] == {"terms": ["Charisma"]}
    assert fir["cereri"][-1]["metoda"] == "DELETE"


async def test_transcrierea_esuata_se_sterge_si_ridica(fir, monkeypatch):
    async def fara_asteptare(_):
        return None
    monkeypatch.setattr(soniox.asyncio, "sleep", fara_asteptare)
    fir["raspunsuri"] += [
        (201, {"id": "t2", "status": "queued"}),
        (200, {"id": "t2", "status": "error", "error_type": "file_not_found", "error_message": "nu există"}),
        (204, None),
    ]
    with pytest.raises(soniox.EroareSoniox):
        await soniox.transcrie_complet("https://x/b.webm", {}, "")
    assert fir["cereri"][-1]["metoda"] == "DELETE"
