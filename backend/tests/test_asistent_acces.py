# -*- coding: utf-8 -*-
"""Asistent Minută e în probă: îl văd doar administratorii, chiar dacă grupul are „*”."""
import acces
import storage


def _cfg():
    return acces.config_implicita({"ana@totalsoft.ro": acces.ERP, "ion@totalsoft.ro": acces.TOTALSOFT})


def test_echipa_erp_nu_vede_modulul_in_proba(monkeypatch):
    monkeypatch.delenv("MODULE_PENTRU_TOTI", raising=False)
    permise = acces.module_permise("ana@totalsoft.ro", _cfg())
    assert "asistent-minuta" not in permise
    assert "minuta" in permise and "scop-core" in permise


def test_adminul_vede_modulul_in_proba(monkeypatch):
    monkeypatch.setenv("ADMIN_EMAILS", "daniel.toma@totalsoft.ro")
    monkeypatch.delenv("MODULE_PENTRU_TOTI", raising=False)
    assert "asistent-minuta" in acces.module_permise("daniel.toma@totalsoft.ro", _cfg())


def test_modulul_se_deschide_din_variabila_de_mediu(monkeypatch):
    monkeypatch.setenv("MODULE_PENTRU_TOTI", "asistent-minuta")
    assert "asistent-minuta" in acces.module_permise("ana@totalsoft.ro", _cfg())
    # grupul TotalSoft are doar Minută: deschiderea nu-i dă și modulul nou
    assert acces.module_permise("ion@totalsoft.ro", _cfg()) == ["minuta"]


def test_minutele_asistentului_au_folder_in_repository():
    assert "asistent-minuta" in storage.ALLOWED_TOOLS
    assert acces.TOOL_MODUL["asistent-minuta"] == "asistent-minuta"
