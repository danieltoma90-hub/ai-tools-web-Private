# -*- coding: utf-8 -*-
"""Asamblarea unui document de scop Charisma ERP CORE, pe structura de 11 capitole.

Conținutul standard CORE NU se scrie aici: vine din `tools.shared.charisma_core.SECTIUNI`,
sursa unică de adevăr. Skill-ul adaugă peste el contextul clientului și elementele
suplimentare declarate în `input/2-suplimentar/`.

Regulă: denumirile de module și tranzacții se iau din manualele CORE
(docs/erp_training/surse/) — nu se inventează.
"""
from __future__ import annotations

import pathlib
import re
from dataclasses import dataclass, field

from . import stil
from .capitol import alege_sectiuni, scrie_sectiune
from .charisma_core import Flux

PLACEHOLDER = "[ de completat ]"


@dataclass(frozen=True)
class Suplimentar:
    """Un element cerut peste standardul CORE.

    `in_modul` = cheia unei secțiuni CORE (ex. "financiar") dacă elementul se adaugă în
    interiorul acelui modul; None dacă primește capitol propriu în cap. 4.
    """
    titlu: str
    intro: str = ""
    puncte: list[str] = field(default_factory=list)
    fluxuri: list[Flux] = field(default_factory=list)
    nota: str = ""
    in_modul: str | None = None
    incadrare: str = "Inclus"
    capturi: list[tuple[str, str]] = field(default_factory=list)   # (cale, legenda)
    tabel_extra: tuple | None = None   # (titlu, antet, randuri): tabel dupa cel de fluxuri


@dataclass(frozen=True)
class Cerinta:
    """O cerinta a clientului, confruntata cu raspunsul TotalSoft.

    `incadrare`: "A" acoperit integral, "P" partial, "D" de definit, "M" modul sau
    functionalitate Charisma pe care o putem livra, ofertata cu buget distinct, "N" in afara
    scopului acestui document.

    „M" si „N" se despart pentru ca spun lucruri diferite cititorului: la „M" aria are solutie
    la noi, intr-o etapa ulterioara; la „N" nu o acopera nimeni prin oferta aceasta. In forma
    „apdn" ele apar in grupe separate, in forma „trei-grupe" in subcapitole separate.
    """
    zona: str
    cerinta: str
    raspuns: str
    incadrare: str = "A"


@dataclass
class Client:
    nume: str = PLACEHOLDER
    nume_complet: str = ""
    # Propoziția cu care se deschide capitolul 1: cine e beneficiarul, pe scurt. Lipsă, se ia
    # prima frază din `domeniu` — profilul complet al activității rămâne în capitolul de context.
    prezentare: str = ""
    domeniu: str = ""
    entitati: list[str] = field(default_factory=list)
    # „societati" cand entitatile sunt persoane juridice distincte, „locatii" cand sunt puncte de
    # lucru ale aceleiasi societati. Scrie diferit capitolul 2.2: o singura firma nu are „evidenta
    # contabila pe entitate".
    tip_entitati: str = "societati"
    situatie_actuala: list[tuple[str, str]] = field(default_factory=list)
    obiective: list[str] = field(default_factory=list)
    observatii: str = ""

    @property
    def e_grup(self) -> bool:
        return len(self.entitati) > 1

    @classmethod
    def din_config(cls, cfg: dict) -> "Client":
        c = cfg.get("client", {})
        return cls(
            nume=c.get("nume") or PLACEHOLDER,
            nume_complet=c.get("nume_complet", ""),
            prezentare=c.get("prezentare", ""),
            domeniu=c.get("domeniu", ""),
            entitati=list(c.get("entitati", [])),
            observatii=c.get("observatii", ""),
        )


@dataclass
class ScopCorelat:
    """Documentul de scop cu care prezentul document se delimiteaza.

    `denumire` e numele sub care apare in text (implicit „scopul de Producție"), ca documentul sa
    numeasca aria concreta, nu o relatie abstracta.
    `relatie` inlocuieste paragraful construit in capitolul 1. E nevoie de el cand scopurile
    corelate sunt mai multe: fraza implicita vorbeste despre „cele doua documente".
    """
    exista: bool = False
    titlu: str = ""
    arie_acoperita: str = ""
    coduri: list[str] = field(default_factory=list)
    denumire: str = "scopul de Producție"
    relatie: str = ""

    @property
    def denumire_capitalizata(self) -> str:
        return self.denumire[0].upper() + self.denumire[1:] if self.denumire else ""

    @classmethod
    def din_config(cls, cfg: dict) -> "ScopCorelat":
        # se accepta si cheia veche, ca configurarile existente sa nu se rupa
        d = cfg.get("scop_corelat") or cfg.get("document_frate") or {}
        implicit = cls()
        return cls(
            exista=bool(d.get("exista")),
            titlu=d.get("titlu", ""),
            arie_acoperita=d.get("arie_acoperita", ""),
            coduri=list(d.get("coduri", [])),
            denumire=d.get("denumire") or implicit.denumire,
            relatie=d.get("relatie", ""),
        )


# --------------------------------------------------------------------------- capitole

# Ce aduce implementarea, în absența unui text scris pe client. Rămâne la nivelul la care e
# adevărat pentru orice implementare CORE — ce se schimbă în felul de a lucra —, fără să repete
# lista din capitolul de beneficii: acolo se enumeră funcțional, aici se spune pe scurt de ce
# contează. Un client cu miză proprie își pune propriul text prin `VALOARE`.
SOLUTIE_IMPLICITA = "Charisma ERP CORE"

VALOARE_IMPLICITA = (
    "Activitatea se mută pe un singur sistem, în care documentul primar se operează o dată și "
    "produce automat efectul în stoc, în evidența partenerilor și în contabilitate. Dispar "
    "reintroducerea manuală între evidențe paralele și diferențele care rezultă din ea, iar "
    "fiecare cifră poate fi urmărită până la documentul care a generat-o. Pe această bază, "
    "situația creanțelor, a stocurilor și a rezultatului se citește pe date curente, nu "
    "reconstituită la sfârșit de lună."
)


def _fraza(text: str) -> str:
    """Închide fraza cu punct, dacă nu se termină deja cu unul — denumirile de societăți se
    termină în abreviere („S.R.L."), iar un punct în plus se vede."""
    return text if text.rstrip().endswith((".", "!", "?")) else text + "."


def _prima_fraza(text: str) -> str:
    """Prima frază dintr-un text de mai multe paragrafe. Profilul complet al activității stă în
    capitolul de context; aici e nevoie doar de propoziția care spune cine e beneficiarul.

    Tăierea cere literă mare după punct, altfel „X S.R.L. produce ambalaje." s-ar opri la
    abrevierea din denumirea societății — exact cuvântul de care nu se poate lipsi propoziția."""
    bucata = (text or "").strip().split("\n")[0].strip()
    if not bucata:
        return ""
    return re.split(r"(?<=[.!?])\s+(?=[A-ZĂÂÎȘȚ])", bucata, maxsplit=1)[0].strip()


def _cap1_scop(doc, client: Client, corelat: ScopCorelat, nr: int,
               valoare: str | list[str] | None = None,
               solutie: str = SOLUTIE_IMPLICITA) -> None:
    """Capitolul 1: cui ne adresăm, ce rol are documentul, ce aduce implementarea.

    Nu mai anunță structura pe capitole. O listă de capitole repetă cuprinsul și, cum capitolele
    se pot stinge din configurare, ajungea să trimită la capitole care nu există în document."""
    stil.heading(doc, f"{nr}. Scopul documentului", 1)

    prezentare = client.prezentare or _prima_fraza(client.domeniu)
    stil.para(doc, prezentare or f"{client.nume_complet or client.nume} — {PLACEHOLDER}.")

    # „la FERMADOR S.R.L." se termină deja cu punct: adăugat încă unul, iese „S.R.L..".
    rol = _fraza(f"Rolul documentului. Prezentul document descrie soluția pe care TotalSoft o "
                 f"propune pentru acoperirea ariilor integrate {solutie} la {client.nume}")
    stil.para(doc,
        f"{rol} El delimitează "
        f"scopul funcțional ofertat — ce anume se configurează, se dezvoltă și se pune în "
        f"funcțiune, și ce rămâne în afara ariei —, constituie baza tehnică a ofertei comerciale "
        f"și rămâne referința față de care se validează implementarea.")

    if corelat.exista:
        stil.para(doc, corelat.relatie or (
            f"Relația cu {corelat.denumire}. {corelat.arie_acoperita or PLACEHOLDER} face obiectul "
            f"documentului {corelat.titlu or PLACEHOLDER}. Cele două documente sunt complementare și "
            f"nu se suprapun; capitolul de delimitare detaliază explicit granița dintre ele."))

    bucati = [valoare] if isinstance(valoare, str) else list(valoare or []) or [VALOARE_IMPLICITA]
    stil.para(doc, f"Ce aduce implementarea. {bucati[0]}")
    for extra in bucati[1:]:
        stil.para(doc, extra)


def scoate_randuri_de_flux(doc, coduri: list[str] | None) -> None:
    """Șterge din tabelele de fluxuri rândurile cu codurile date.

    `curata_pentru_client` lucrează pe paragrafe, deci nu ajunge la fluxuri: ele sunt rânduri de
    tabel, cu codul în prima celulă. Un flux pe care ședința l-a scos trebuie să dispară din
    tabel, altfel „ce rămâne din standard" e doar o părere, iar documentul oferă mai departe ce
    tocmai s-a tăiat.

    Ca și la buline, un cod care nu potrivește nimic e eroare: înseamnă că s-a schimbat catalogul
    și filtrul ar tăcea exact când nu mai taie."""
    coduri = [c.strip().upper() for c in (coduri or []) if c.strip()]
    if not coduri:
        return
    gasite = {c: 0 for c in coduri}
    for t in doc.tables:
        for rand in list(t.rows):
            cod = rand.cells[0].text.strip().upper()
            if cod in gasite:
                gasite[cod] += 1
                rand._tr.getparent().remove(rand._tr)
    lipsa = [c for c, n in gasite.items() if n == 0]
    if lipsa:
        raise AssertionError(f"coduri de flux care nu există în document: {lipsa}")


def curata_pentru_client(doc, scoate: list[str] | None, reformulari: list[tuple[str, str]] | None):
    """Scoate sau rescrie, în documentul gata construit, pasaje din conținutul CORE partajat.

    Unele capabilități standard nu se ofertează unui client anume — la o fermă care vinde la
    traderi pe bază de contract și listă de preț, nici campaniile de discount, nici plafonul de
    credit nu au obiect. Ele vin însă din `charisma_core.py`, care alimentează toate documentele,
    deci nu se pot șterge de la sursă fără a-i afecta pe ceilalți clienți.

    Se lucrează pe textul asamblat al paragrafului sau al celulei, nu pe elementele `w:t`:
    corectorul Word sparge frazele în runuri, iar o înlocuire pe element ratează orice potrivire
    care traversează două runuri — și, mai rău, raportează succes.

    Fiecare intrare trebuie să potrivească ceva. Dacă textul din sursa partajată se schimbă,
    filtrul ar înceta să mai taie, în silență; de aceea lipsa unei potriviri este eroare.
    """
    scoate = scoate or []
    reformulari = reformulari or []
    gasite = {t: 0 for t in scoate}
    gasite.update({v: 0 for v, _ in reformulari})

    for p in list(doc.paragraphs):
        text = p.text
        taiat = next((t for t in scoate if t in text), None)
        if taiat:
            gasite[taiat] += 1
            p._p.getparent().remove(p._p)
            continue
        for vechi, nou in reformulari:
            if vechi in text:
                gasite[vechi] += 1
                text = text.replace(vechi, nou)
        if text != p.text:
            stil.scrie_text(p, text)

    for t in doc.tables:
        for r in t.rows:
            vazut = set()
            for c in r.cells:
                if id(c._tc) in vazut:
                    continue
                vazut.add(id(c._tc))
                text = c.text
                for vechi, nou in reformulari:
                    if vechi in text:
                        gasite[vechi] += 1
                        text = text.replace(vechi, nou)
                if text != c.text:
                    for extra in list(c.paragraphs)[1:]:
                        extra._element.getparent().remove(extra._element)
                    stil.scrie_text(c.paragraphs[0], text)

    lipsa = [t for t, n in gasite.items() if n == 0]
    if lipsa:
        raise AssertionError("intrări de curățare care nu au potrivit nimic — probabil s-a "
                             f"schimbat textul din sursa partajată: {lipsa[:3]}")


def _cap_lant_valoric(doc, client: Client, lv: dict, nr: int) -> None:
    """Lanțul valoric al beneficiarului și unde intervine soluția în el.

    Capitolul răspunde la întrebarea „ce câștigă firma", pe verigile activității, nu pe module:
    arată unde se formează sau se pierde valoarea în fluxul propriu și ce aduce soluția în fiecare
    punct. Spre deosebire de capitolul de beneficii, care enumeră efecte, acesta le așază pe
    drumul real al mărfii, de la intrarea în fermă până la valorificare.

    Conținutul vine din modulul de client, prin `LANT_VALORIC`: `intro`, `verigi` (rândurile
    tabelului) și `blocuri` — subcapitolele de după tabel, fiecare cu titlu, introducere, buline
    și paragraf de închidere.
    """
    stil.heading(doc, f"{nr}. Lanțul valoric {client.nume} și contribuția soluției", 1)
    stil.para(doc, lv["intro"])

    stil.heading(doc, f"{nr}.1. Verigile lanțului și unde se formează valoarea", 2)
    stil.tabel(doc, ["Veriga", "Unde se câștigă sau se pierde valoare", "Ce aduce soluția",
                     "Indicator urmărit"],
               lv["verigi"], latimi=[3.1, 4.6, 5.4, 3.4])

    for i, bloc in enumerate(lv["blocuri"], start=2):
        stil.heading(doc, f"{nr}.{i}. {bloc['titlu']}", 2)
        stil.para(doc, bloc["intro"])
        stil.bullets(doc, bloc["puncte"])
        stil.para(doc, bloc["incheiere"])


def _cap_context(doc, client: Client, nr: int) -> None:
    stil.heading(doc, f"{nr}. Contextul proiectului", 1)

    stil.heading(doc, f"{nr}.1. Profilul activității", 2)
    for bucata in (client.domeniu or PLACEHOLDER).split("\n"):
        if bucata.strip():
            stil.para(doc, bucata.strip())

    if client.e_grup:
        if client.tip_entitati == "locatii":
            stil.heading(doc, f"{nr}.2. Structura pe locații", 2)
            stil.para(doc,
                "Activitatea se desfășoară într-o singură societate, pe mai multe locații, cu "
                "roluri distincte:")
            stil.bullets(doc, client.entitati)
            stil.para(doc,
                "Charisma ERP folosește o bază de date comună, cu locații distincte și drepturi de "
                "utilizator alocate pe locație. Documentele operaționale se înregistrează la "
                "locația care le generează, evidența contabilă rămâne unică la nivelul societății, "
                "iar situațiile se pot obține pe o singură locație sau centralizat.")
        else:
            stil.heading(doc, f"{nr}.2. Structura pe entități", 2)
            stil.para(doc,
                "Activitatea se desfășoară pe mai multe societăți, cu roluri distincte:")
            stil.bullets(doc, client.entitati)
            stil.para(doc,
                "Charisma ERP folosește o bază de date comună, cu locații distincte și drepturi de "
                "utilizator alocate pe locație. Fiecare entitate își păstrează propriile documente, "
                "propria contabilitate și propriile declarații.")
        urm = 3
    else:
        urm = 2

    stil.heading(doc, f"{nr}.{urm}. Situația actuală și punctele de îmbunătățire", 2)
    if client.situatie_actuala:
        stil.tabel_doua_coloane(doc, ["Situația actuală", "Cum se adresează în Charisma"],
                                client.situatie_actuala)
    else:
        stil.para(doc, PLACEHOLDER + " — se completează din minuta de analiză.")

    stil.heading(doc, f"{nr}.{urm + 1}. Obiectivele urmărite prin implementare", 2)
    stil.bullets(doc, client.obiective or [PLACEHOLDER])


def _cap_abordare(doc, nr: int, calendar: list | None = None,
                  nota_calendar: str = "") -> None:
    """Abordarea și metodologia, cu un al treilea subcapitol când se dă un calendar.

    `calendar` — rânduri (etapa, ce cuprinde, săptămânile), ca în documentele de scop ale
    verticalelor. Calendarul stă aici, nu în capitol propriu: etapele lui sunt fazele descrise
    în metodologie, puse pe săptămâni.
    """
    stil.heading(doc, f"{nr}. Abordarea și metodologia de implementare", 1)

    stil.heading(doc, f"{nr}.1. Abordarea propusă", 2)
    stil.para(doc,
        "Implementarea se realizează etapizat, pe module, nu simultan pe toate ariile; planul se "
        "stabilește de comun acord la începutul proiectului.")
    stil.bullets(doc, [
        "Analiza pe fluxuri de business, împreună cu responsabilii fiecărei zone.",
        "Elaborarea și validarea în comun a specificației contractuale, printr-un proces iterativ; "
        "ceea ce se consemnează în specificație constituie scopul livrat.",
        "Configurarea sistemului și testarea pe fluxuri complete de business.",
        "Instruirea utilizatorilor, testarea de acceptanță și punerea în funcțiune, cu asistență în "
        "perioada de stabilizare.",
    ])
    stil.para(doc,
        "Se urmărește autonomia beneficiarului asupra aplicației: configurările, drepturile de "
        "utilizator și rapoartele pot fi întreținute de utilizatorii proprii. Estimarea finală de "
        "efort se realizează după validarea fluxurilor de către echipele tehnică și de business.")

    stil.heading(doc, f"{nr}.2. Metodologia TotalSoft", 2)
    stil.para(doc,
        "Metodologia de desfășurare a proiectelor are ca fundament standardele din domeniul "
        "managementului de proiect stabilite de Project Management Institute. Documentele care "
        "guvernează desfășurarea proiectului sunt Contractul, Project Charter-ul și Specificația de "
        "Implementare, împreună cu anexele acestora; orice înțelegere neformalizată în unul dintre "
        "aceste documente nu se ia în considerare.")
    stil.para(doc,
        "Proiectul este guvernat de echilibrul triplei constrângeri — Obiect, Buget și Timp: orice "
        "modificare a obiectului influențează bugetul sau durata de implementare.")
    stil.para(doc, "Fiecare subproiect parcurge următoarele faze:")
    stil.bullets(doc, [
        "Iniţiere proiect", "Analiză și design", "Dezvoltări suplimentare",
        "Configurare și instalare", "Migrare date", "Școlarizare",
        "Testare de acceptanță", "Lansarea în producție și acceptanța soluției",
    ])
    stil.para(doc,
        "Fiecare fază produce unul sau mai multe livrabile, recepționate prin documente de "
        "acceptanță de fază. Echipa TotalSoft cuprinde rolurile de Susținător Proiect, Manager "
        "Client, Project Manager, Consultant și Suport tehnic; o persoană poate îndeplini mai multe "
        "roluri.")

    if calendar:
        stil.heading(doc, f"{nr}.3. Calendar de implementare (estimativ)", 2)
        stil.tabel(doc, ["Etapa", "Ce cuprinde", "Săptămânile"], calendar,
                   latimi=[3.4, 9.8, 2.8])
        if nota_calendar:
            stil.para(doc, nota_calendar)


# Rolurile și responsabilitățile pe etape sunt aceleași la orice implementare Charisma: se scriu
# aici o singură dată, cu numele beneficiarului pus la rulare, și se pot înlocui din conținutul
# clientului când proiectul are roluri proprii (un consultant tehnic pentru echipamente, de pildă).
def _roluri_implicite(client: Client) -> list[list[str]]:
    nume = client.nume
    return [
        ["Sponsor proiect", "TotalSoft",
         "Asigură resursele proiectului și este punctul de escaladare din partea TotalSoft."],
        ["Manager client", "TotalSoft", f"Relația comercială și contractuală cu {nume}."],
        ["Project Manager", "TotalSoft",
         "Planul și calendarul, raportarea stării, riscurile, cererile de modificare."],
        ["Consultanți de business", "TotalSoft",
         "Analiza, specificația, configurarea, testarea internă, instruirea utilizatorilor-cheie, "
         "asistența la testarea de acceptanță și la pornire."],
        ["Consultant tehnic", "TotalSoft",
         "Instalarea mediilor de test și de producție, migrarea datelor, asistența tehnică."],
        ["Sponsor proiect", nume,
         "Își asumă noul mod de lucru; decide prioritățile, cererile de modificare și acceptanța."],
        ["Utilizatori-cheie", nume,
         "Câte unul pe fiecare arie funcțională: participă la analiză, validează specificația pe "
         "aria lor, execută testarea de acceptanță și îi instruiesc pe ceilalți utilizatori."],
        ["Administrator de sistem", nume,
         "Serverul, mediile de lucru, accesul echipei TotalSoft, drepturile utilizatorilor."],
    ]


def _etape_implicite(client: Client) -> list[list[str]]:
    nume = client.nume
    return [
        ["Inițiere", "Kick-off, planul de proiect și de comunicare.",
         "Desemnează utilizatorii-cheie și administratorul de sistem."],
        ["Analiză", "Conduce sesiunile pe fiecare arie funcțională.",
         "Participă cu responsabilii ariilor; confirmă structura de gestiuni și de locații."],
        ["Specificație", "Redactează specificația de implementare.",
         "Validează specificația, arie cu arie."],
        ["Configurare și import", "Configurează sistemul și importă datele.",
         "Pregătește datele în șabloanele TotalSoft; asigură serverul, mediul de test și accesul."],
        ["Testare internă și instruire",
         "Testează fluxurile complete; instruiește utilizatorii-cheie.",
         "Utilizatorii-cheie participă la instruire."],
        ["Testare de acceptanță", "Asistă testarea.",
         "Execută testele pe fluxurile complete și semnează acceptanța."],
        ["Pornire și asistență",
         "Asistență la pornire și în perioada de stabilizare; documentația și predarea către "
         "suport.",
         f"Operează activitatea în Charisma; utilizatorii-cheie îi instruiesc pe ceilalți "
         f"utilizatori."],
    ]


def _cap_organizare(doc, client: Client, nr: int, roluri: list | None = None,
                    etape: list | None = None, guvernanta: str = "") -> None:
    """Cine ce face în proiect: rolurile, forul de decizie și responsabilitățile pe etape."""
    stil.heading(doc, f"{nr}. Organizarea proiectului și guvernanța", 1)

    stil.heading(doc, f"{nr}.1. Roluri și responsabilități", 2)
    stil.tabel(doc, ["Rol", "Partea", "Responsabilități"],
               roluri or _roluri_implicite(client), latimi=[3.4, 2.4, 10.2])
    stil.para(doc, "O persoană poate îndeplini mai multe roluri. Echipa fiecărei părți se "
                   "nominalizează la inițierea proiectului.")

    stil.heading(doc, f"{nr}.2. Guvernanța", 2)
    stil.para(doc, guvernanta or (
        "Proiectul pornește cu o ședință de kick-off, în care se aprobă planul de proiect și "
        "planul de comunicare. Pe parcurs, starea proiectului se urmărește în ședințe de status, "
        "iar deciziile care depășesc nivelul echipei de proiect — priorități, cereri de "
        "modificare, acceptanță, efectul unei premise neîndeplinite — se iau în comitetul de "
        "coordonare, cu participarea conducerii ambelor părți. Planul și bugetul se actualizează "
        "după fiecare decizie a comitetului."))

    stil.heading(doc, f"{nr}.3. Responsabilități pe etape", 2)
    stil.tabel(doc, ["Etapa", "TotalSoft", client.nume],
               etape or _etape_implicite(client), latimi=[3.0, 6.5, 6.5])


def _cap_structura_oferta(doc, nr: int, componente: list, intro: str = "",
                          nota: str = "") -> None:
    """Ce cuprinde oferta, pe componente livrate și acceptate separat."""
    stil.heading(doc, f"{nr}. Structura ofertei", 1)
    stil.para(doc, intro or (
        "Efortul și valoarea fiecărei componente sunt în estimarea de buget atașată, care "
        "reprezintă plafonul pentru scopul descris în acest document."))
    stil.tabel(doc, ["Componenta", "Ce cuprinde", "Când se livrează", "Cum se acceptă"],
               componente, latimi=[2.8, 7.4, 2.6, 3.2])
    if nota:
        stil.para(doc, nota)


def _cap_ipoteze(doc, nr: int, ipoteze: list) -> None:
    """Ipotezele estimării: ce s-a presupus și ce se întâmplă dacă realitatea diferă.

    Rândurile sunt (ipoteza, ce se întâmplă dacă diferă); codul P1, P2… se pune aici, ca
    numerotarea să nu se întrețină de mână în conținutul clientului.
    """
    stil.heading(doc, f"{nr}. Ipotezele care stau la baza estimării", 1)
    randuri = [[f"P{i}", a, b] for i, (a, b) in enumerate(ipoteze, start=1)] or \
              [["P1", PLACEHOLDER, PLACEHOLDER]]
    stil.tabel(doc, ["Nr.", "Ipoteza", "Dacă situația reală diferă"], randuri,
               latimi=[1.2, 8.0, 6.8])


def _cap_acceptanta(doc, client: Client, nr: int, livrabile: list,
                    intro_cereri: str = "") -> None:
    """Cum intră o cerință nouă în scop și cum se acceptă ce s-a livrat."""
    stil.heading(doc, f"{nr}. Cereri de modificare și acceptanță", 1)

    stil.heading(doc, f"{nr}.1. Cererile de modificare", 2)
    stil.para(doc, intro_cereri or (
        "Este firesc ca în analiză cerințele să se detalieze. Cerințele care necesită configurări "
        "specifice avansate, peste funcționalitățile descrise în acest document, se transpun în "
        "cereri de modificare. Întrucât orice modificare a obiectului influențează bugetul sau "
        "durata, cererea urmează pașii de mai jos:"))
    stil.bullets(doc, [
        f"Cererea o formulează {client.nume} sau rezultă din analiză și se înregistrează la "
        f"Project Manager.",
        "TotalSoft o descrie și estimează efortul și efectul asupra calendarului.",
        f"{client.nume} decide implementarea, în comitetul de coordonare.",
        "Cererea aprobată se consemnează în specificația de implementare sau într-o anexă la "
        "contract, iar planul și bugetul se actualizează.",
    ])
    stil.para(doc, "O cerere care nu a parcurs acești pași nu modifică scopul, calendarul sau "
                   "bugetul.")

    stil.heading(doc, f"{nr}.2. Acceptanța", 2)
    stil.para(doc, "Fiecare fază se încheie cu livrabilele ei, recepționate prin documente de "
                   "acceptanță de fază. Componentele ofertei se acceptă separat, pe criteriile "
                   "de mai jos.")
    stil.tabel(doc, ["Livrabil", "Criteriul de acceptare", "Cum se consemnează"],
               livrabile or [[PLACEHOLDER, PLACEHOLDER, PLACEHOLDER]],
               latimi=[3.6, 8.4, 4.0])


def _scrie_suplimentar_propriu(doc, e: Suplimentar, eticheta: str) -> None:
    stil.heading(doc, f"{eticheta}. {e.titlu}", 2)
    if e.intro:
        stil.para(doc, e.intro)
    if e.puncte:
        stil.para(doc, "Funcționalități", bold=True)
        stil.bullets(doc, e.puncte)
    if e.fluxuri:
        stil.tabel_fluxuri(doc, e.fluxuri)
    if e.tabel_extra:
        titlu_tabel, antet, randuri = e.tabel_extra
        if titlu_tabel:
            stil.para(doc, titlu_tabel, bold=True)
        stil.tabel(doc, antet, randuri)
    for cale, legenda in e.capturi:
        stil.captura(doc, cale, legenda)
    if e.nota:
        # o nota poate purta mai multe precizari; fiecare linie devine paragraf propriu
        for bucata in e.nota.split("\n"):
            if bucata.strip():
                stil.para(doc, bucata.strip())


def _cap_solutie(doc, client: Client, sectiuni, suplimentare: list[Suplimentar], nr: int,
                 flux=None, ordine=None, denumire_corelat: str | None = None,
                 solutie: str = SOLUTIE_IMPLICITA, grupuri: list[dict] | None = None) -> int:
    """Capitolul soluției: standardul CORE, elementele suplimentare și, opțional, fluxul.

    `ordine` — lista care dictează ordinea subcapitolelor: chei de secțiune CORE amestecate cu
    titluri de elemente suplimentare cu capitol propriu. Fără ea, se scriu secțiunile CORE în
    ordinea canonică, apoi elementele cu capitol propriu.
    `flux` — rânduri (etapă, ce se întâmplă în Charisma, rezultat) pentru primul subcapitol.
    `grupuri` — când soluția cuprinde două familii de module, fiecare își ia capitolul ei, cu
    subcapitolele proprii, în loc să intre toate într-o singură listă. Un grup e
    `{"titlu": …, "intro": …, "ordine": […]}`; reunite, ordinele grupurilor trebuie să acopere
    exact o dată fiecare secțiune și fiecare element cu capitol propriu. `ordine` și `grupuri`
    se exclud: una spune un capitol, cealaltă mai multe.

    Întoarce numărul de capitole scrise, ca numerotarea să curgă mai departe.
    """
    if grupuri and ordine:
        raise ValueError("`ordine` și `grupuri` nu se folosesc împreună: una descrie un singur "
                         "capitol de soluție, cealaltă mai multe.")
    pe_modul: dict[str, list[Suplimentar]] = {}
    proprii: dict[str, Suplimentar] = {}
    for e in suplimentare:
        if e.in_modul:
            pe_modul.setdefault(e.in_modul, []).append(e)
        else:
            proprii[e.titlu] = e

    def _dupa(doc_, sectiune):
        """Elementele atașate se scriu în interiorul modulului, după tabelul lui de fluxuri."""
        for e in pe_modul.get(sectiune.cheie, []):
            stil.para(doc_, e.titlu, bold=True)
            if e.intro:
                stil.para(doc_, e.intro)
            if e.puncte:
                stil.bullets(doc_, e.puncte)
            if e.fluxuri:
                stil.tabel_fluxuri(doc_, e.fluxuri)
            if e.tabel_extra:
                titlu_tabel, antet, randuri = e.tabel_extra
                if titlu_tabel:
                    stil.para(doc_, titlu_tabel, bold=True)
                stil.tabel(doc_, antet, randuri)
            for cale, legenda in e.capturi:
                stil.captura(doc_, cale, legenda)
            if e.nota:
                for bucata in e.nota.split("\n"):
                    if bucata.strip():
                        stil.para(doc_, bucata.strip())

    necunoscute = set(pe_modul) - {s.cheie for s in sectiuni}
    if necunoscute:
        raise ValueError("Elemente atașate unor module care nu intră în document: "
                         + ", ".join(sorted(necunoscute)))

    pe_cheie = {s.cheie: s for s in sectiuni}

    def _verifica(secvente: list[list]) -> None:
        """Reunite, secvențele acoperă exact o dată fiecare secțiune și fiecare element propriu."""
        toate = [x for s in secvente for x in s]
        necunoscute_ordine = [x for x in toate if x not in pe_cheie and x not in proprii]
        if necunoscute_ordine:
            raise ValueError("Ordine de capitol necunoscută: " + ", ".join(necunoscute_ordine))
        repetate = sorted({x for x in toate if toate.count(x) > 1})
        if repetate:
            raise ValueError("Elemente scrise de mai multe ori: " + ", ".join(repetate))
        lipsa = [c for c in pe_cheie if c not in toate] + [t for t in proprii if t not in toate]
        if lipsa:
            raise ValueError("Elemente absente din ordinea declarată: " + ", ".join(lipsa))

    def _scrie_capitol(numar: int, titlu: str, intro: str, secventa: list,
                       cu_flux: bool) -> None:
        stil.heading(doc, f"{numar}. {titlu}", 1)
        stil.para(doc, intro)
        index = 1
        if cu_flux and flux:
            stil.heading(doc, f"{numar}.{index}. Fluxul operațional acoperit", 2)
            # „în {denumire}” cere acuzativ, deci merge cu forma nominativa a denumirii;
            # „aparține” ar cere dativ si ar produce un acord greșit.
            trimitere = (f" Ce este tratat în {denumire_corelat} este marcat ca atare."
                         if denumire_corelat else "")
            stil.para(doc, "Tabelul urmărește lanțul acoperit de prezentul document, etapă cu "
                           "etapă." + trimitere)
            stil.tabel(doc, ["Etapa", "Ce se întâmplă în Charisma", "Rezultat"], flux,
                       latimi=[3.4, 9.0, 4.2])
            index += 1
        for cheie in secventa:
            if cheie in pe_cheie:
                scrie_sectiune(doc, pe_cheie[cheie], f"{numar}.{index}", nivel=1,
                               dupa_sectiune=_dupa)
            else:
                _scrie_suplimentar_propriu(doc, proprii[cheie], f"{numar}.{index}")
            index += 1

    if grupuri:
        _verifica([list(g.get("ordine") or []) for g in grupuri])
        for i, g in enumerate(grupuri):
            titlu = g.get("titlu") or f"Soluția ofertată — {solutie}"
            implicit = (f"Capitolul descrie funcționalitățile care intră în scopul implementării "
                        f"la {client.nume}, pe module, cu fluxurile operaționale acoperite.")
            _scrie_capitol(nr + i, titlu, g.get("intro") or implicit,
                           list(g.get("ordine") or []), cu_flux=(i == 0))
        return len(grupuri)

    secventa = list(ordine) if ordine else [s.cheie for s in sectiuni] + list(proprii)
    if ordine:
        _verifica([secventa])
    _scrie_capitol(nr, f"Soluția ofertată — {solutie}",
                   f"Capitolul descrie funcționalitățile {solutie} care intră în scopul "
                   f"implementării la {client.nume}, pe module, cu fluxurile operaționale "
                   f"acoperite.", secventa, cu_flux=True)
    return 1


def _cap_beneficii(doc, beneficii: list, nr: int, intro: str = "",
                   antet: list[str] | None = None) -> None:
    """Beneficiile, în una din două forme, după cum vine conținutul clientului.

    Buline, când `beneficii` sunt șiruri — forma veche, pe care o folosesc documentele deja
    livrate. Tabel „ce s-a cerut / cum răspunde soluția / ce câștigă compania", când sunt
    rânduri de câte trei: așa se vede, pe fiecare cerință formulată în discuții, ce se schimbă
    în lucrul de zi cu zi, fără ca beneficiul să fie o afirmație generală.
    """
    stil.heading(doc, f"{nr}. Beneficiile soluției", 1)
    if intro:
        stil.para(doc, intro)
    pe_randuri = bool(beneficii) and all(isinstance(b, (list, tuple)) for b in beneficii)
    if pe_randuri:
        stil.tabel(doc, antet or ["Ce s-a cerut", "Cum răspunde soluția", "Ce câștigă compania"],
                   [list(b) for b in beneficii], latimi=[5.2, 5.4, 5.4])
    else:
        stil.bullets(doc, beneficii or [PLACEHOLDER])


_FORME_ACOPERIRE = ("apdn", "trei-grupe")

_GRUPE_APDN = {
    "A": ("Cerințe acoperite integral (A)",
          "Cerințele de mai jos se realizează cu funcționalitățile descrise mai sus și sunt "
          "cuprinse în efortul ofertat."),
    "P": ("Cerințe acoperite parțial (P)",
          "Pentru cerințele de mai jos platforma dispune de mecanismul necesar, însă forma finală "
          "depinde de decizii care se iau în analiză."),
    "D": ("Cerințe care necesită definire prin analiză dedicată (D)",
          "Elementele de mai jos nu pot fi dimensionate pe baza informațiilor disponibile în "
          "această etapă și nu sunt cuprinse în efortul ofertat."),
    "M": ("Module și funcționalități Charisma ofertate distinct (M)",
          "Platforma are module și aplicații dedicate pentru zonele de mai jos. Ele nu fac parte "
          "din pachetul Charisma ERP CORE și nu sunt cuprinse în efortul ofertat prin prezentul "
          "document: fiecare este o soluție ofertată cu buget distinct, într-o etapă ulterioară."),
    "N": ("Cerințe în afara scopului acestui document (N)",
          "Zonele de mai jos aparțin altor module sau produse și se ofertează distinct."),
}

# Forma cu trei grupe, folosită de documentele de scop TotalSoft: parțial și de-definit se
# prezintă împreună, întrucât ambele lasă o parte a efortului în afara bugetului ofertat.
_GRUPE_TREI = (
    ("Elemente incluse explicit în efortul ofertat", ("A",),
     "Elementele de mai jos sunt acoperite de funcționalitățile descrise mai sus și intră în "
     "efortul ofertat prin prezentul document."),
    ("Elemente acoperite parțial sau care necesită analiză dedicată", ("P", "D"),
     "Pentru elementele de mai jos mecanismul de bază este disponibil, însă forma finală sau "
     "dimensionarea depind de decizii care se iau în analiză."),
    ("Module și funcționalități Charisma în afara scopului ofertat", ("M",),
     "Ariile de mai jos au soluție pe platforma Charisma, însă în afara pachetului ERP CORE: "
     "module și aplicații dedicate sau funcționalități construite pe modul de lucru al companiei. "
     "Niciuna nu este cuprinsă în efortul ofertat prin prezentul document — fiecare este o soluție "
     "ofertată cu buget distinct, într-o etapă ulterioară. Sunt enumerate pentru ca imaginea "
     "soluției să fie completă și pentru ca punctele în care ating scopul ofertat să fie vizibile."),
    ("Arii în afara scopului acestui document", ("N",),
     "Ariile de mai jos nu fac obiectul prezentului document și nu sunt cuprinse în efortul "
     "ofertat."),
)


def _numeral(n: int, substantiv_singular: str, substantiv_plural: str) -> str:
    """„un element", „4 elemente", „23 de elemente" — numeralul românesc cere „de" de la 20."""
    if n == 1:
        return f"1 {substantiv_singular}"
    rest = n % 100
    de = "de " if n >= 20 and (rest == 0 or rest >= 20) else ""
    return f"{n} {de}{substantiv_plural}"


def _grup_numarat(n: int, singular: str, plural: str) -> str:
    """„1 acoperit integral" / „14 acoperite integral" — participiul se acordă cu numărul."""
    return f"{n} {singular if n == 1 else plural}"


# Etichetele din fraza de sinteză, pe forma capitolului. În forma cu trei grupe fraza trebuie să
# numească chiar grupele care urmează, altfel anunță patru încadrări și afișează trei — defect
# reparat de mână la Teldo v9, aici reparat la sursă.
_SINTEZA_APDN = [
    (("A",), "acoperit integral", "acoperite integral"),
    (("P",), "acoperit parțial", "acoperite parțial"),
    (("D",), "care necesită definire prin analiză dedicată",
     "care necesită definire prin analiză dedicată"),
    (("M",), "acoperit de un modul Charisma ofertat distinct",
     "acoperite de module Charisma ofertate distinct"),
    (("N",), "ofertat distinct", "ofertate distinct"),
]
_SINTEZA_TREI = [
    (("A",), "inclus explicit în efortul ofertat", "incluse explicit în efortul ofertat"),
    (("P", "D"), "acoperit parțial sau care necesită analiză dedicată",
     "acoperite parțial sau care necesită analiză dedicată"),
    (("M",), "acoperit de un modul Charisma ofertat distinct",
     "acoperite de module Charisma ofertate distinct"),
    (("N",), "în afara scopului acestui document",
     "în afara scopului acestui document"),
]

# Toate încadrările recunoscute. Lista e sursa pentru numărătoare și pentru verificarea că
# nicio cerință nu rămâne pe dinafară: o literă nouă trebuie adăugată și într-o grupă, altfel
# rândurile ei ar dispărea din document fără niciun semn.
_INCADRARI = ("A", "P", "D", "M", "N")


def _fraza_de_acoperire(numar: dict[str, int], forma: str) -> str:
    """Câte elemente au fost analizate și cum se împart. Încadrările fără elemente se sar."""
    total = sum(numar.values())
    bucati = [_grup_numarat(n, s, p)
              for chei, s, p in (_SINTEZA_APDN if forma == "apdn" else _SINTEZA_TREI)
              if (n := sum(numar.get(k, 0) for k in chei))]
    if len(bucati) > 1:
        enumerare = ", ".join(bucati[:-1]) + f" și {bucati[-1]}"
    else:
        enumerare = bucati[0]
    return f"Au fost analizate {_numeral(total, 'element', 'elemente')}: {enumerare}."


def _cap_acoperire(doc, cerinte: list[Cerinta], nr: int, forma: str = "apdn") -> None:
    if forma not in _FORME_ACOPERIRE:
        raise ValueError(f"Formă de acoperire necunoscută: {forma!r}. "
                         f"Valori acceptate: {', '.join(_FORME_ACOPERIRE)}")

    titlu_cap = ("Analiza de acoperire a cerințelor" if forma == "apdn"
                 else "Scopul ofertat și delimitări")
    stil.heading(doc, f"{nr}. {titlu_cap}", 1)
    # Intro-ul numește chiar grupele care urmează: într-un document cu module ofertate distinct,
    # „acoperit parțial" anunță o grupă care nu există, iar grupa care există rămâne nespusă.
    if any(c.incadrare == "M" for c in cerinte):
        stil.para(doc,
            "Capitolul precizează, pentru claritate contractuală, ce intră în efortul ofertat, ce "
            "se poate acoperi cu module ofertate distinct și ce rămâne în afara scopului. O arie "
            "neacoperită nu înseamnă o cerință refuzată: înseamnă că se livrează printr-un modul "
            "ofertat separat sau că soluția și efortul aferent nu pot fi definite pe baza "
            "informațiilor disponibile în această etapă.")
    else:
        stil.para(doc,
            "Capitolul precizează, pentru claritate contractuală, ce intră în efortul ofertat, ce "
            "este acoperit parțial și ce rămâne în afara scopului. O arie neacoperită nu înseamnă "
            "o cerință refuzată: înseamnă că soluția și efortul aferent nu pot fi definite pe baza "
            "informațiilor disponibile în această etapă.")

    index = 1
    if forma == "apdn":
        stil.heading(doc, f"{nr}.{index}. Modul de încadrare a cerințelor", 2); index += 1
        stil.tabel(doc, ["Încadrare", "Ce înseamnă", "Efect asupra efortului ofertat"], [
            ["A. Acoperit",
             "Cerința se realizează integral prin configurare sau prin dezvoltările deja "
             "dimensionate.", "Inclus în efortul ofertat"],
            ["P. Acoperit parțial",
             "Mecanismul de bază este inclus, însă forma finală depinde de decizii care se "
             "stabilesc în analiză.",
             "Partea de bază inclusă; extinderea se estimează după analiză"],
            ["D. De definit",
             "Realizabilă pe platformă, dar fără o analiză dedicată soluția nu poate fi definită.",
             "Neinclus în efortul ofertat"],
            ["N. În afara scopului",
             "Aparține altui modul, altui produs sau altei secțiuni a ofertei.",
             "Se ofertează distinct"],
        ], latimi=[2.6, 8.0, 5.4])

    if not cerinte:
        stil.para(doc, PLACEHOLDER + " — încadrarea element cu element se completează din "
                                     "informațiile transmise de beneficiar.")
        return

    numar = {k: sum(1 for c in cerinte if c.incadrare == k) for k in _INCADRARI}
    necunoscute = sorted({c.incadrare for c in cerinte} - set(_INCADRARI))
    if necunoscute:
        raise ValueError(f"Încadrări necunoscute în cerințe: {', '.join(necunoscute)}. "
                         f"Valori acceptate: {', '.join(_INCADRARI)}")
    stil.para(doc, _fraza_de_acoperire(numar, forma))

    grupe = ([(t, (k,), i) for k, (t, i) in _GRUPE_APDN.items()] if forma == "apdn"
             else list(_GRUPE_TREI))
    acoperite = {k for _, chei, _ in grupe for k in chei}
    if set(_INCADRARI) - acoperite:
        raise ValueError(f"Forma {forma!r} nu are grupă pentru încadrările "
                         f"{', '.join(sorted(set(_INCADRARI) - acoperite))}")
    for titlu, chei, intro in grupe:
        grup = [c for c in cerinte if c.incadrare in chei]
        if not grup:
            continue
        stil.heading(doc, f"{nr}.{index}. {titlu}", 2); index += 1
        stil.para(doc, intro)
        stil.tabel(doc, ["Zona", "Elementul", "Răspunsul soluției"],
                   [[c.zona, c.cerinta, c.raspuns] for c in grup], latimi=[2.6, 5.4, 8.6])


def _cap_delimitare(doc, corelat: ScopCorelat, zone, nr: int, intro: str | None = None) -> None:
    """Delimitarea față de scopul corelat.

    `zone` — rânduri (zona, tratată în, punctul de interfațare). Când lipsesc, se construiește
    un tabel-schelet din codurile declarate în configurare.
    """
    stil.heading(doc, f"{nr}. Delimitarea față de {corelat.denumire}", 1)
    stil.para(doc, intro or (
        "Cele două documente acoperă arii complementare și au fost construite astfel încât să nu se "
        "suprapună. Tabelul precizează granița și punctele în care cele două scopuri se ating. "
        "Prefixele de cod se repetă între documente, motiv pentru care fiecare trimitere precizează "
        "documentul din care provine codul."))
    randuri = list(zone) if zone else (
        [[c, corelat.titlu or PLACEHOLDER, PLACEHOLDER] for c in corelat.coduri]
        or [[PLACEHOLDER, corelat.titlu or PLACEHOLDER, PLACEHOLDER]])
    stil.tabel(doc, ["Zona", "Tratată în", "Punctul de interfațare"], randuri,
               latimi=[4.6, 3.6, 8.8])


def _cap_premise(doc, nr: int, extra: dict[str, list[str]] | None = None) -> None:
    """Premisele standard, plus punctele suplimentare pe client.

    `extra` are cheile „infrastructura”, „date” si „organizare”; punctele se adauga la finalul
    subcapitolului corespunzator. Fara ele, capitolul iese identic pentru toate documentele.
    """
    extra = extra or {}
    stil.heading(doc, f"{nr}. Premise și responsabilități", 1)
    stil.para(doc,
        "Buna funcționare a soluției presupune îndeplinirea următoarelor condiții, care revin în "
        "sarcina beneficiarului și se stabilesc împreună în etapa de analiză:")
    stil.heading(doc, f"{nr}.1. Infrastructură", 2)
    stil.bullets(doc, [
        "Stații Windows pentru operarea în back-office. Charisma ERP este o aplicație client-server "
        "pe Windows, care poate fi instalată on-premise sau în cloud.",
        "Imprimante pentru documentele emise, cu consumabilele și formularele aferente.",
        "Conexiune la internet pentru integrările cu ANAF și pentru relația cu băncile.",
    ] + list(extra.get("infrastructura", [])))
    stil.heading(doc, f"{nr}.2. Date și pregătire operațională", 2)
    stil.bullets(doc, [
        "Nomenclatoarele de articole și de parteneri, cu proprietățile și clasificările aferente.",
        # Modelele de contare nu se pomenesc în scop: vin deja configurate, iar ce se ofertează
        # este generarea notelor contabile. Premisa de aici le cerea beneficiarului „agreate cu
        # departamentul de contabilitate", adică exact ce nu facem obiect de ofertă.
        "Soldurile, balanța de inițializare, stocurile și registrul de mijloace fixe la data punerii "
        "în funcțiune.",
    ] + list(extra.get("date", [])))
    stil.heading(doc, f"{nr}.3. Organizare", 2)
    stil.bullets(doc, [
        "Utilizator și parolă individuale pentru fiecare operator, cu drepturi pe grupuri.",
        "Key-users desemnați pe fiecare arie, cu disponibilitate pentru analiză, testare și instruire.",
        "Un administrator de aplicație din partea beneficiarului.",
        "Testarea pe fluxuri complete de business; nu se recomandă lucrul în paralel în două sisteme.",
        "Asumarea la nivel de management a noului mod de lucru.",
    ] + list(extra.get("organizare", [])))


def _cap_confirmari(doc, puncte: list[tuple[str, str]], nr: int) -> None:
    stil.heading(doc, f"{nr}. Puncte de confirmat înainte de validarea scopului", 1)
    stil.para(doc,
        "Următoarele aspecte necesită confirmarea beneficiarului. Ele influențează atât soluția, cât "
        "și efortul de implementare, și se clarifică în prima etapă a analizei.")
    randuri = [[str(i), a, b] for i, (a, b) in enumerate(puncte, start=1)] or \
              [["1", PLACEHOLDER, PLACEHOLDER]]
    stil.tabel(doc, ["Nr.", "Aspect de confirmat", "De ce contează"], randuri,
               latimi=[1.2, 8.0, 7.0])


def _cap_sinteza(doc, sectiuni, suplimentare: list[Suplimentar], nr: int) -> None:
    stil.heading(doc, f"{nr}. Sinteza scopului funcțional", 1)
    stil.para(doc,
        "Tabelul consolidează, pe coduri, scopul propus. Este destinat utilizării ca anexă la ofertă "
        "și la specificația contractuală.")
    randuri = []
    for s in sectiuni:
        coduri = [f.cod for f in s.fluxuri]
        interval = f"{coduri[0]} - {coduri[-1]}" if len(coduri) > 1 else (coduri[0] if coduri else s.prefix)
        randuri.append([interval, s.titlu, "Inclus"])
    for e in suplimentare:
        coduri = [f.cod for f in e.fluxuri]
        interval = f"{coduri[0]} - {coduri[-1]}" if len(coduri) > 1 else (coduri[0] if coduri else "—")
        randuri.append([interval, e.titlu, e.incadrare])
    stil.tabel(doc, ["Cod", "Funcționalitate", "Încadrare bugetară"], randuri,
               latimi=[2.2, 9.3, 5.0])


def _cap_validare(doc, client: Client, nr: int) -> None:
    stil.heading(doc, f"{nr}. Validarea scopului", 1)
    stil.para(doc,
        "Prezentul document reprezintă scopul funcțional descris, care reflectă cerințele "
        "identificate și constituie baza ofertei comerciale, urmând ca detalierea la nivel de "
        "soluție să fie realizată în specificația de implementare elaborată în etapa de analiză.")
    semnatura = "Nume și prenume:\n\nFuncție:\n\nData:\n\nSemnătura:"
    stil.tabel(doc, [f"Din partea {client.nume}", "Din partea TotalSoft S.A."],
               [[semnatura, semnatura]], latimi=[8.3, 8.3], bold_prima_coloana=False)


def _rescrie_antet_subsol(doc, cfg_stil: dict, client: Client, versiune: str) -> None:
    """Rescrie antetul și linia de subsol moștenite din gazdă.

    Gazda e un document de client: antetul îi numește aria, iar subsolul îi poartă numele. Lăsate
    așa, documentul nou le tipărește pe fiecare pagină.
    """
    subsol = cfg_stil.get("subsol")
    if subsol is None:
        subsol = f"{client.nume}  |  Charisma ERP  |  v{versiune}"
    stil.rescrie_antet_subsol(doc, text_antet=cfg_stil.get("antet"), text_subsol=subsol)


# --------------------------------------------------------------------------- asamblare

def genereaza(cfg: dict, cale_iesire, client: Client | None = None,
              suplimentare: list[Suplimentar] | None = None,
              beneficii: list[str] | None = None,
              confirmari: list[tuple[str, str]] | None = None,
              acoperire: list[Cerinta] | None = None,
              delimitare: list | None = None,
              flux_operational: list | None = None,
              ordine_cap4: list | None = None,
              grupuri_solutie: list | None = None,
              delimitare_intro: str | None = None,
              premise_extra: dict[str, list[str]] | None = None,
              lant_valoric: dict | None = None,
              valoare: str | list[str] | None = None,
              calendar: list | None = None,
              nota_calendar: str = "",
              beneficii_intro: str = "",
              organizare: dict | None = None,
              oferta: dict | None = None,
              ipoteze: list | None = None,
              acceptanta: list | None = None,
              scoate_buline: list[str] | None = None,
              scoate_fluxuri: list[str] | None = None,
              reformulari: list[tuple[str, str]] | None = None):
    """Construiește documentul complet și îl salvează. Întoarce calea scrisă."""
    client = client or Client.din_config(cfg)
    corelat = ScopCorelat.din_config(cfg)
    suplimentare = suplimentare or []
    cap = cfg.get("capitole", {})
    sc = cfg.get("sectiuni_core", {})
    sectiuni = alege_sectiuni(
        fara=None if sc.get("toate", True) else (sc.get("fara") or None),
        doar=None if sc.get("toate", True) else (sc.get("doar") or None),
    )

    gazda = (cfg.get("stil", {}) or {}).get("document_gazda") or None
    stil.reseteaza_contorul_figurilor()
    doc = stil.document_din_gazda(gazda)
    _rescrie_antet_subsol(doc, cfg.get("stil", {}) or {}, client,
                          d.get("versiune", "1.0") if (d := cfg.get("document", {})) else "1.0")

    # Numerotarea se rescrie, nu se mosteneste: gazda isi aduce cu ea valorile puse in cache
    # („Pag. 19 / 1"), care raman vizibile pana cand cineva deschide documentul si da F9.
    stil.rescrie_numerotarea(doc, (cfg.get("stil", {}) or {}).get(
        "numerotare", "Pag. {PAGE} / {NUMPAGES}"))

    d = cfg.get("document", {})
    # Numele soluției ofertate. Implicit „Charisma ERP CORE", fiindcă asta descriu documentele
    # generate de aici; un document care cuprinde și un alt modul al platformei îl schimbă din
    # configurare, altfel capitolul 1 și titlul capitolului de soluție ar anunța mai puțin decât
    # cuprinde documentul. `aria_acoperita` înlocuiește rândul de pe copertă, unde enumerarea
    # secțiunilor CORE nu mai este, singură, aria acoperită.
    solutie = d.get("solutie") or SOLUTIE_IMPLICITA
    stil.rescrie_proprietati(
        doc,
        titlu=f"{d.get('titlu', '')} | {client.nume}".strip(" |"),
        subiect=d.get("subtitlu", ""),
        autor=d.get("furnizor", "TotalSoft S.A."),
    )
    stil.para(doc, d.get("titlu", "Descrierea soluției ofertate"), bold=True)
    stil.para(doc, d.get("subtitlu", "Implementare Charisma ERP CORE"), bold=True)
    stil.para(doc, f"Beneficiar: {client.nume_complet or client.nume}")
    stil.tabel(doc, ["Element", "Detaliu"], [
        ["Beneficiar", client.nume_complet or client.nume],
        ["Furnizor", d.get("furnizor", "TotalSoft S.A.")],
        ["Aria acoperită", d.get("aria_acoperita")
         or f"{solutie}: " + ", ".join(s.titlu for s in sectiuni)],
        ["Documente corelate", corelat.titlu or "—"],
        ["Versiune document", d.get("versiune", "1.0")],
        ["Elaborat de", d.get("elaborat_de", "Echipa de consultanță TotalSoft, Delivery ERP")],
    ], latimi=[4.5, 12.0])

    if cap.get("cuprins", False):
        stil.cuprins(doc)

    nr = 1
    _cap1_scop(doc, client, corelat, nr, valoare, solutie=solutie); nr += 1
    if cap.get("context", True):
        _cap_context(doc, client, nr); nr += 1
    # Abordarea si metodologia descriu munca noastra, nu solutia oferita, deci nu intra
    # implicit: scopul explica beneficiarului ce acoperim, nu cum lucreaza consultantul.
    # Lantul valoric sta intre context si solutie: cititorul vede ce castiga, pe verigile
    # activitatii lui, inainte sa intre in descrierea pe module.
    if lant_valoric and cap.get("lant_valoric", True):
        _cap_lant_valoric(doc, client, lant_valoric, nr); nr += 1
    if cap.get("abordare", False):
        _cap_abordare(doc, nr, calendar=calendar, nota_calendar=nota_calendar); nr += 1
    # Organizarea proiectului sta intre metodologie si solutie, ca la documentele de scop ale
    # verticalelor: cititorul vede cine lucreaza inainte sa intre in ce se livreaza.
    if cap.get("organizare", False):
        org = organizare or {}
        _cap_organizare(doc, client, nr, roluri=org.get("roluri"), etape=org.get("etape"),
                        guvernanta=org.get("guvernanta", "")); nr += 1
    nr += _cap_solutie(doc, client, sectiuni, suplimentare, nr,
                       flux=flux_operational, ordine=ordine_cap4,
                       denumire_corelat=corelat.denumire if corelat.exista else None,
                       solutie=solutie, grupuri=grupuri_solutie)
    if cap.get("beneficii", True):
        _cap_beneficii(doc, beneficii or [], nr, intro=beneficii_intro); nr += 1
    if cap.get("structura_oferta", False):
        of = oferta or {}
        _cap_structura_oferta(doc, nr, of.get("componente") or [],
                              intro=of.get("intro", ""), nota=of.get("nota", "")); nr += 1
    if cap.get("acoperire", True):
        _cap_acoperire(doc, acoperire or [], nr,
                       forma=(cfg.get('stil', {}) or {}).get('forma_acoperire', 'apdn'))
        nr += 1
    if cap.get("delimitare", True) and corelat.exista:
        _cap_delimitare(doc, corelat, delimitare or [], nr, intro=delimitare_intro)
        nr += 1
    if cap.get("premise", True):
        _cap_premise(doc, nr, premise_extra); nr += 1
    if cap.get("ipoteze", False):
        _cap_ipoteze(doc, nr, ipoteze or []); nr += 1
    if cap.get("confirmari", True):
        _cap_confirmari(doc, confirmari or [], nr); nr += 1
    if cap.get("acceptanta", False):
        _cap_acceptanta(doc, client, nr, acceptanta or []); nr += 1
    if cap.get("sinteza", True):
        _cap_sinteza(doc, sectiuni, suplimentare, nr); nr += 1
    if cap.get("validare", True):
        _cap_validare(doc, client, nr)

    props = doc.core_properties
    props.title = f"{d.get('titlu')} - Charisma ERP CORE | {client.nume}"
    props.subject = f"Scop Charisma ERP CORE - {client.nume}"

    # Curățarea per client se face aici, pe documentul construit, înaintea transliterării:
    # pasajele vin din conținutul CORE partajat, care nu se poate modifica pentru un singur
    # client, iar textele căutate sunt scrise cu diacritice.
    if scoate_buline or reformulari:
        curata_pentru_client(doc, scoate_buline, reformulari)
    scoate_randuri_de_flux(doc, scoate_fluxuri)

    if (cfg.get("stil", {}) or {}).get("fara_diacritice"):
        stil.transliterare_document(doc)

    cale = pathlib.Path(cale_iesire)
    cale.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(cale))
    return cale
