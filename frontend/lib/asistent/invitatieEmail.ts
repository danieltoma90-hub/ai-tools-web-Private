// Invitația pe email la traducerea live: gazda scrie (sau lipește din Outlook) adresele invitaților, iar
// pagina îi deschide aplicația de email (Outlook) cu mesajul gata scris: subiectul ședinței, linkul și
// câte un rând în română, engleză și turcă. Gazda îl trimite de acolo, cu semnătura ei. Adresele nu
// pleacă la server și nu se păstrează nicăieri: merg direct în mesaj.

const ANTET_SUBIECT = "Traducere live / Live translation / Canlı çeviri";
// o adresă întreagă, doar cu litere ASCII: ce nu se potrivește îi arătăm gazdei, nu ghicim
const ADRESA = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
/** Cât stă iframe-ul în pagină: Chrome are nevoie de el cât pornește aplicația de email. */
export const PASTRARE_IFRAME_MS = 10_000;
/** Câte adrese se trimit odată: cât încape în sală (MAX_INVITATI în backend). */
export const MAX_ADRESE = 20;

/** Adresele dintr-o listă scrisă sau lipită: separate prin virgulă, „;” sau rând nou, ori „Nume <adresă>”. */
export function adreseEmail(text: string): { bune: string[]; gresite: string[] } {
  const bune: string[] = [];
  const gresite: string[] = [];
  const vazute = new Set<string>();
  for (const intrare of text.split(/[,;\r\n]+/)) {
    const t = intrare.trim();
    if (!t) continue;
    // numele din „Ayşe Yılmaz <ayse@firma.com.tr>” se lasă deoparte; adresele sunt bucățile cu „@”
    const cuAt = t.split(/[\s<>"()[\]]+/).filter((x) => x.includes("@"));
    if (!cuAt.length) {
      gresite.push(t);
      continue;
    }
    for (const bucata of cuAt) {
      const a = bucata.replace(/^mailto:/i, "").replace(/\.+$/, "");
      if (!ADRESA.test(a)) {
        gresite.push(bucata);
        continue;
      }
      const cheie = a.toLowerCase();
      if (vazute.has(cheie)) continue;
      vazute.add(cheie);
      bune.push(a);
    }
  }
  return { bune, gresite };
}

/** Subiectul și corpul mesajului: linkul sus, pe rândul lui, apoi câte o explicație pe limbă. */
export function invitatieEmail(o: { link: string; partener: string; subiect: string }): { subiect: string; corp: string } {
  const subiect = [ANTET_SUBIECT, o.partener.trim(), o.subiect.trim()].filter(Boolean).join(" · ");
  const corp = [
    "Bună ziua / Hello / Merhaba,",
    "",
    o.link,
    "",
    "RO: Traducerea live a ședinței. Nu aveți nevoie de cont: deschideți linkul, alegeți limba și citiți. Linkul funcționează doar cât durează ședința.",
    "EN: Live translation of the meeting. No account needed: open the link, choose your language and read. The link works only while the meeting is running.",
    "TR: Toplantının canlı çevirisi. Hesap gerekmez: bağlantıyı açın, dilinizi seçin ve okuyun. Bağlantı yalnızca toplantı süresince çalışır.",
  ].join("\r\n");
  return { subiect, corp };
}

/** Adresa mailto: pentru Outlook: destinatarii separați cu „;” (Outlook nu ia virgula), restul codat. */
export function adresaMailto(adrese: string[], m: { subiect: string; corp: string }): string {
  const catre = adrese.map((a) => encodeURIComponent(a).replace(/%40/g, "@")).join(";");
  return `mailto:${catre}?subject=${encodeURIComponent(m.subiect)}&body=${encodeURIComponent(m.corp)}`;
}

/** Deschide aplicația de email. Dintr-un iframe ascuns, nu prin adresa paginii: în ședința live, un
 *  link mailto: obișnuit pornește avertismentul „Părăsești site-ul?” (verificat în Chrome), iar
 *  din iframe aplicația se deschide fără să atingă pagina. */
export function deschideEmail(url: string, doc: Document = document): void {
  const f = doc.createElement("iframe");
  f.style.display = "none";
  f.src = url;
  doc.body.appendChild(f);
  setTimeout(() => f.remove(), PASTRARE_IFRAME_MS);
}
