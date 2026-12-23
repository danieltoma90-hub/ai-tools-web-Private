// Tipurile Asistentului de minută — aceleași forme ca în backend/asistent/sesiune.py.

export type Limba = "tr" | "en" | "ro";
export const LIMBI: Limba[] = ["tr", "en", "ro"];
export const NUME_LIMBA: Record<string, string> = { tr: "Türkçe", en: "English", ro: "Română" };
export const COD_LIMBA: Record<string, string> = { tr: "TR", en: "EN", ro: "RO" };

export type Segment = {
  n: number;
  v: string;
  start: number;
  end: number;
  limba: string;
  /** Toate limbile cuvintelor frazei (o frază poate amesteca turca cu engleza). */
  limbi?: string[];
  text: string;
  trad?: string;
  nesigure: [number, number, number][];
  sursa?: string;
  subiect?: string;
};

export type Trimitere = { tip: "ora" | "document" | "manual"; eticheta: string; ms: number | null };

export type Card = {
  id: string;
  tip: string;
  eticheta: string;
  titlu: string;
  text: string;
  trimiteri: Trimitere[];
  intrebare: string;
  minuta_tip: string;
  incredere: number;
  creat_ms: number;
  stare: string;
  ver: number;
  cod?: string;
  nume?: string;
};

export type Vorbitor = {
  cod: string;
  nume: string;
  cum: string;
  org: string;
  sugestie: { nume: string; ms: number; citat: string } | null;
  unit_cu: string | null;
  /** Unirea a făcut-o pagina, recunoscând vocea după o continuare (nu utilizatorul). */
  unit_auto?: boolean;
  unire_propusa: string | null;
  ver: number;
  n: number;
  prima_ms: number;
  sursa: string;
};

export type SubiectAgenda = {
  id: string;
  titlu: string;
  stare: "nou" | "curent" | "discutat";
  motiv: string;
  adaugat_in_sedinta: boolean;
};

export type TipMinuta = "decizie" | "actiune" | "deschis" | "moment";
export type ItemMinuta = { id: string; tip: TipMinuta; text: string; ms: number; sursa: string; ver?: number };

export type Discutie = {
  id: string;
  intrebare: string;
  raspuns: string;
  stare: "in_curs" | "gata" | "eroare";
  cu_manual: boolean;
  ms: number;
  ver: number;
};

export type Participant = { nume: string; org: string; rol: string };

export type Setari = {
  limba_start: Limba;
  traducere: Limba | "";
  limba_intrebari: Limba;
  model_live: string;
  model_doc: string;
  manuale: boolean;
  module_manuale: string[];
  verificare_sens: boolean;
  sugestii_agenda: boolean;
  /** Asistentul Claude în ședință; oprit = doar transcriere și traducere (fără cost Claude live). */
  asistent_activ: boolean;
  /** Detecția sfârșitului de frază la Soniox: text final mai repede, vorbitori separați mai slab. */
  detectie_final_fraza: boolean;
  limita_usd: number;
  participanti: Participant[];
  glosar: string[];
  domeniu: string;
  surse: { microfon: boolean; online: boolean };
};

export type Cost = {
  claude_usd: number;
  soniox_usd: number;
  total_usd: number;
  apeluri: number;
  limita_usd: number;
  oprit: boolean;
};

export type DocContext = {
  id: string;
  tip: string;
  sursa: "repository" | "sesiune" | "incarcat";
  cale: string;
  nume: string;
  data?: string;
  motiv?: string;
  // doar la ședințele din lista de minute (GET /sesiuni/{sid}/context/minute)
  partener?: string;
  acelasi_partener?: boolean;
  stare?: string;
  /** Câte minute s-au generat din ședința aceea; cu cel puțin una, în context intră ultima. */
  minute?: number;
};

export type LocVerificat = {
  tip: "motor" | "sens" | "suprapunere" | "nume";
  ms: number;
  v: string;
  auzit: string;
  text: string;
  incredere?: number;
};

export type Final = {
  segmente: Segment[];
  de_verificat: LocVerificat[];
  intervale: Record<string, [number, number][]>;
  sursa: string;
  avertizari: string[];
  coduri_noi: string[];
};

/** „ciorna”: ședința oprită pentru moment (o pauză lungă), de unde se continuă sau se finalizează. */
export type StareSesiune = "pregatire" | "transcrisa" | "live" | "ciorna" | "procesare" | "finala";

/** Răspunsul trecerilor ciornă ↔ live. */
export type StareScurta = { stare: StareSesiune; durata_ms: number; ver: number };

export type Comparatie = {
  rezumat: string;
  doar_in_asistent: string[];
  doar_in_vtt: string[];
  diferente: { subiect: string; asistent: string; vtt: string; observatie: string }[];
  nume_si_cifre: { asistent: string; vtt: string; observatie: string }[];
  verdict: string;
  cost_usd?: number;
  creat?: string;
  minuta?: string;
};

export type Sesiune = {
  id: string;
  email: string;
  creat: string;
  actualizat: string;
  stare: StareSesiune;
  sursa: "live" | "fisier" | "vtt";
  ver: number;
  partener: { id: string; nume: string; tara?: string };
  subiect: string;
  setari: Setari;
  agenda: SubiectAgenda[];
  treceri: { subiect: string; ms: number }[];
  context: { documente: DocContext[]; caractere?: number };
  acord: { ora: string } | null;
  durata_ms: number;
  pentru_minuta: ItemMinuta[];
  momente: { id: string; ms: number; nota: string }[];
  carduri: Card[];
  discutie: Discutie[];
  sugestie_subiect: SugestieSubiect | null;
  scanare: { ultima_ms: number; n: number; eroare: string; oprita_limita?: boolean };
  audio: { rulari: { r: number; start_ms: number; parti: number; bytes: number; reunit?: boolean }[] };
  final: {
    stare: string;
    eroare: string;
    avertizari: string[];
    sursa?: string;
    decizii?: number;
    actiuni?: number;
    deschise?: number;
    de_verificat?: number;
  };
  minute: { filename: string; storage_path: string; creat: string }[];
  comparatie: Comparatie | null;
  corecturi: { ms: number; limba: string; inainte: string; dupa: string }[];
  segmente: Segment[];
  vorbitori_lista: Vorbitor[];
  cost_public: Cost;
  /** Secundele Soniox de până acum: fluxurile pornite după o reîncărcare sau o ciornă numără în continuare. */
  cost?: { soniox_live_s?: number; soniox_traducere_s?: number; soniox_invitati_s?: number };
  final_date?: Final | null;
  /** La citirea ședinței: altă filă (sau alt dispozitiv) o înregistrează acum. */
  motor_altul?: boolean;
  /** Linkul invitaților (văd doar traducerea live, fiecare în limba lui), cât ședința e live. */
  link?: LinkInvitati | null;
};

/** Linkul invitaților: cine îl are intră fără cont, doar la traducerea live. */
export type LinkInvitati = { cod: string; creat: string };

/** Un invitat, cum îl vede gazda: numele dat de el, dacă e conectat acum și în ce limbă citește
 *  (`limbi`: una, sau două când urmărește două coloane; lipsește la un server mai vechi). */
export type Invitat = { id: string; nume: string; conectat: boolean; limba: string; limbi?: string[] };
export type StareInvitati = { link: LinkInvitati | null; invitati: Invitat[] };

/** O frază din firul unei limbi, cum o văd invitații: originalul, traducerea și limba vorbirii. */
export type LinieFir = { k: number; text: string; trad: string; limba: string; ms: number };
export type DeschisFir = { text: string; trad: string; limba: string };

export type RaspunsFirInvitat = {
  stare: "live" | "pauza" | "incheiata" | "asteptare";
  gazda_activa: boolean;
  /** Gazda a deschis deja fluxul pentru limba asta. */
  pornita: boolean;
  limba: string;
  linii: LinieFir[];
  deschis: DeschisFir | null;
  ver: number;
  titlu: string;
  /** Amprenta a ce vede invitatul; pagina o trimite înapoi, iar serverul așteaptă cât e aceeași. Un
   *  server de dinainte n-o are (atunci pagina citește o dată pe secundă). */
  v?: string;
};

export type RaspunsFirGazda = {
  cerute: string[];
  invitati: Invitat[];
  stare: string;
  /** Unde a rămas numerotarea fiecărei limbi pe server (după o reîncărcare a paginii gazdei). */
  max_k: Record<string, number>;
};

export type SugestieSubiect = {
  id: string;
  tip: "schimbare" | "nou";
  subiect_id: string;
  titlu: string;
  motiv: string;
  ms: number;
};

export type RaspunsLive = {
  ack: number;
  ver: number;
  carduri: Card[];
  discutie: Discutie[];
  pentru_minuta: ItemMinuta[] | null;
  vorbitori: Vorbitor[] | null;
  agenda: SubiectAgenda[];
  sugestie_subiect: SugestieSubiect | null;
  scanare: { in_curs: boolean; ultima_ms: number; n: number; eroare: string };
  cost: Cost;
  stare: StareSesiune;
  /** Altă filă (sau alt dispozitiv) înregistrează ședința: fila asta doar citește. */
  motor_altul?: boolean;
  /** Altă filă a cerut înregistrarea: fila asta oprește ședința pentru moment, iar aceea o continuă. */
  predare?: boolean;
};

export type StareServicii = {
  claude: boolean;
  soniox: {
    configurat: boolean;
    ok: boolean;
    mesaj: string;
    sold?: { disponibil_usd: number; epuizat: boolean; plata_automata: boolean } | null;
  };
  manuale: string[];
  module_manuale: Record<string, string>;
  modele: Record<string, string>;
  admin: boolean;
  preturi: { soniox_live_ora: number; soniox_traducere_ora: number; soniox_asincron_ora: number };
};

export type Partener = { id: string; nume: string; tara: string; domeniu: string; creat: string };

export type RezumatSesiune = {
  id: string;
  creat: string;
  actualizat: string;
  stare: StareSesiune;
  sursa: string;
  partener: { id: string; nume: string };
  subiect: string;
  durata_ms: number;
  minute: number;
  audio_bytes: number;
  cost_usd: number;
};

export type Fisa = {
  nume_oficial: string;
  pe_scurt: string[];
  investitii: { text: string; an: string; sursa: string }[];
  cifre: { indicator: string; an: string; valoare: string; sursa: string }[];
  de_spus: string[];
  surse: { titlu: string; url: string }[];
  observatii: string;
  generat_la: string;
  model: string;
  cost_usd: number;
};

export type Eveniment = { id: string; tip: string; ms?: number; [k: string]: unknown };

export function hms(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`;
}

// Serverul salvează momentele în UTC („2026-12-22T17:33:05+00:00”); pagina le arată în ora
// calculatorului (România: UTC+2 iarna, UTC+3 vara). Formatul rămâne cel de până acum.
function moment(iso?: string | null): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
const doua = (n: number) => String(n).padStart(2, "0");

/** „19:33” */
export function oraLocala(iso?: string | null): string {
  const d = moment(iso);
  return d ? `${doua(d.getHours())}:${doua(d.getMinutes())}` : "—";
}

/** „2026-12-22” */
export function dataLocala(iso?: string | null): string {
  const d = moment(iso);
  return d ? `${d.getFullYear()}-${doua(d.getMonth() + 1)}-${doua(d.getDate())}` : "—";
}

/** „2026-12-22 19:33” */
export function dataOraLocala(iso?: string | null): string {
  return moment(iso) ? `${dataLocala(iso)} ${oraLocala(iso)}` : "—";
}

export function idNou(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function etichetaVorbitor(cod: string, nume?: string): string {
  if (nume) return nume;
  const m = /^V(\d+)$/.exec(cod);
  return m ? `Vorbitor ${m[1]}` : cod;
}

/** Culoarea stabilă a unui cod de vorbitor (aceeași peste tot: transcriere, listă, carduri). */
export function culoareVorbitor(cod: string): string {
  const paleta = ["#2563eb", "#d97706", "#059669", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#dc2626", "#4b5563"];
  const m = /^V(\d+)$/.exec(cod);
  return paleta[((m ? parseInt(m[1], 10) : 9) - 1) % paleta.length];
}
