# AI Tools Web — Context Complet

## Descriere proiect
Aplicație web internă TotalSoft cu tool-uri AI (Minută, Mockup, Scenarii, Training, Scop CORE), autentificare cu Supabase și backend Python/FastAPI.

**Scop CORE** are trei moduri: documentul complet pe 11 capitole, doar capitolul CORE pentru inserare într-un document gazdă, și „Din minutele ședințelor" — confruntă minutele (JSON de minută sau de FitGap, ori .docx) cu un document de scop și spune ce a rămas nesincronizat: ce s-a cerut să se scoată și încă e acolo, ce s-a discutat și lipsește, ce trebuie reformulat. Ultimul mod e sincron și nu folosește model. Modulele `skills/scop_core/minute.py` și `confrunta.py` vin din `D:\AI_Claude\tools\shared\` prin `python tools/sincronizeaza_web.py` (rulat în repo-ul sursă), iar `tests/test_scop_core_sync.py` păzește sincronizarea.

În modul „document", `GET /api/scop-core/catalog` dă ce se poate bifa: cele zece secțiuni CORE (baza, bifate implicit — ce se debifează ajunge în `config.sectiuni_core.fara`) și modulele adiacente din `skills/scop_core/repertoriu/` (MultiCash, Fleet, postcalcul, CashFlow…, nebifate implicit), fiecare cu variantele de text scrise la clienții la care a apărut. Elementul bifat se trimite înapoi ca element suplimentar obișnuit în `continut.suplimentare`, cu fluxurile lui — nu există a doua cale de generare pentru el. Catalogul dă și verticalele de business la care am ofertat (agricultură, industrie alimentară, producție industrială, industrie pe proiecte…), cu câte module și câte proiecte are fiecare; selectorul de industrie din ecran lasă în listă ce am propus acolo, marchează modulele repetate la mai mulți clienți din aceeași industrie și face ca textul implicit al unui modul bifat să fie cel scris în aceeași industrie. Verticala unui client se declară în `continut_<client>.py` din repo-ul sursă (`VERTICALA = "..."`). Datele repertoriului se sincronizează cu același script și sunt păzite de aceleași teste; un element adăugat local și nesincronizat nu apare în catalog.

## Stack tehnic
- **Frontend**: Next.js 16.2.9 (App Router), React 19, Tailwind CSS — deploy pe **Vercel**
- **Backend**: FastAPI (Python) — deploy pe **Render** (free tier)
- **Auth**: Supabase Auth (email/password, JWT ES256)
- **Storage**: Supabase Storage (pentru documente generate)

## URL-uri producție
- **Frontend**: https://ai-tools-web-three.vercel.app
- **Backend**: https://ai-tools-backend-3vvz.onrender.com
- **Supabase project**: `zjmtqitymnrmmmsfoolp`

## Structură repo
```
ai-tools-web/
├── frontend/               # Next.js App Router
│   ├── app/
│   │   ├── (app)/          # Pagini autentificate (cu Sidebar)
│   │   │   ├── minuta/
│   │   │   ├── mockup/
│   │   │   ├── scenarii/
│   │   │   ├── repository/
│   │   │   └── invite/     # Invită useri noi
│   │   ├── api/
│   │   │   ├── auth/
│   │   │   │   ├── login/route.ts      # Form POST handler → Supabase → cookie
│   │   │   │   └── clear-session/      # Logout
│   │   │   └── proxy/[...path]/route.ts # Server-side proxy → FastAPI
│   │   ├── auth/callback/  # Link invitație Supabase
│   │   ├── live/           # Traducere live pentru invitați: publică, fără cont, cu linkul ședinței
│   │   ├── login/          # Form HTML nativ, fără React Server Action
│   │   └── actions/
│   │       ├── auth.ts     # loginAction (nefolosit pt login, dar păstrat)
│   │       └── invite.ts   # inviteUserAction
│   ├── middleware.ts        # JWT expiry check (fără network calls)
│   ├── lib/
│   │   ├── api.ts          # Client calls → /api/proxy/*
│   │   └── auth.ts         # logout()
│   └── components/
│       └── Sidebar.tsx
└── backend/                # FastAPI
    ├── main.py
    ├── auth.py             # JWT verification cu Supabase JWKS
    ├── storage.py          # Supabase Storage helper
    ├── routers/
    │   ├── minuta.py       # POST /api/minuta
    │   ├── mockup.py       # POST /api/mockup
    │   ├── scenarii.py     # POST /api/scenarii
    │   └── documents.py    # GET /api/documents
    ├── pipelines/
    │   ├── minuta_pipeline.py
    │   ├── mockup_pipeline.py
    │   └── scenarii_pipeline.py
    └── skills/
        └── mockup/         # Skill Excel→Word+HTML
```

## Arhitectură auth (IMPORTANT)

### De ce form nativ (nu React Server Action)
Next.js 16 + React 19's Server Actions folosesc `window.fetch` intern cu headerul `Next-Router-State-Tree` care conține caractere non-ASCII → eroare browser. Soluție: `<form method="POST" action="/api/auth/login">` → Route Handler server-side, zero JavaScript în browser.

### De ce middleware fără JWKS
`createRemoteJWKSet` din `jose` face network call la init în Edge Runtime → `MIDDLEWARE_INVOCATION_FAILED`. Soluție: middleware decode JWT payload local (doar verifică expiry), fără verificare semnătură. Securitatea reală e pe FastAPI care verifică semnătura ES256.

### De ce Supabase emite ES256 (nu HS256)
Supabase a schimbat algoritmul JWT la ES256 (asimetric). Cheia `SUPABASE_JWT_SECRET` nu mai e folosită pentru verificare în middleware.

## Flux auth complet
1. `POST /api/auth/login` (Route Handler) → `supabase.co/auth/v1/token` → cookie `auth-token` HttpOnly
2. **middleware.ts** → decode JWT → check expiry → allow/redirect
3. **Pagini** → client fetch → `/api/proxy/*` → Route Handler adaugă `Authorization: Bearer <token>` → FastAPI
4. **FastAPI** → verifică JWT ES256 cu Supabase JWKS → procesează

## Variabile de mediu Vercel (CRITICAL: setate cu `printf`, NU cu PowerShell echo)

```
NEXT_PUBLIC_SUPABASE_URL=https://zjmtqitymnrmmmsfoolp.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_zGrZT3emlDbPD7L5dEs2YA_pdOMLAyp
NEXT_PUBLIC_API_URL=https://ai-tools-backend-3vvz.onrender.com
SUPABASE_SERVICE_ROLE_KEY=<encrypted in Vercel>
SUPABASE_JWT_SECRET=<encrypted in Vercel - unused dar setat>
```

**ATENȚIE BOM**: Dacă env vars sunt setate prin PowerShell `echo "val" | vercel env add`, primesc BOM (U+FEFF = 65279) la poziția 0. Mereu folosiți `printf "val" | vercel env add` din Bash sau setați manual din Vercel Dashboard. Diagnosticul: `charCodeAt(0) === 65279` → BOM prezent.

## Variabile de mediu Render (backend)
```
SUPABASE_URL=https://zjmtqitymnrmmmsfoolp.supabase.co
SUPABASE_SERVICE_KEY=<service role key>
ANTHROPIC_API_KEY=<cheia Anthropic>
FRONTEND_URL=https://ai-tools-web-three.vercel.app
# opționale — comutatoare fără deploy (vezi backend/claude.py)
CLAUDE_MODEL=claude-opus-5-5        # implicit; alt model = schimbare fără cod
CLAUDE_FALLBACKS=default            # „off” dacă CLAUDE_MODEL nu acceptă fallback (ex. claude-sonnet-4-6)
ADMIN_EMAILS=daniel.toma@totalsoft.ro
# Asistent Minută (transcrierea live și finală)
SONIOX_API_KEY=<cheia Soniox, console.soniox.com → API Keys>
SONIOX_REGIUNE=eu                   # opțional; doar după aprobarea regiunii UE în consola Soniox
MODULE_PENTRU_TOTI=asistent-minuta  # opțional; fără el, Asistent Minută îl văd doar adminii
```

## Deploy

### Frontend (Vercel)
Se publică **automat** la push pe `master` (repo conectat la Vercel, Root Directory = `frontend`;
confirmat 06.11.2026: un commit a apărut pe producție în ~100 s, fără `vercel --prod`). Verifică
pe producție cu un text care există doar în commit-ul nou, nu presupune. Variabilele de mediu:
```bash
cd frontend
printf "valoare" | vercel env add NUME_VAR production   # fără BOM!
```

### Backend (Render)
- Se deploy-ează automat din `backend/` folder când se face push pe `master`
- Service name: `ai-tools-backend`
- Build: `pip install -r requirements.txt`
- Start: `uvicorn main:app --host 0.0.0.0 --port $PORT`

## Fiabilitate / Keep-alive (IMPORTANT — nu dezactivați)

Free tier-urile „mor" fără trafic: **Render adoarme după 15 min** (cold start 30-60s), iar **Supabase se PAUZEAZĂ după 7 zile fără activitate în DB** (login/storage picate; reactivare doar manuală din dashboard-ul Supabase).

Soluția activă (revizuită 2026-07-09):
- **Keep-alive Supabase (CRITIC) — ping DIRECT în Supabase, nu prin Render.** Un job cron-job.org (contul lui Daniel), la 6 ore, face `GET https://zjmtqitymnrmmmsfoolp.supabase.co/rest/v1/keepalive?select=id&limit=1` cu headerul `apikey: <cheia publishable>`. Interogarea pe tabelul `public.keepalive` (RLS: anon poate `select`) e activitate de DB → resetează timer-ul de pauză de 7 zile. Răspunde <1s cu `Content-Length` corect (fără cold start, fără „output too large"). Acesta e singurul mecanism care contează — Supabase pauzat = aplicație moartă.
- **Warm-up Render: DEZACTIVAT intenționat.** Pe Render free, cold start-ul (~44s) depășește timeout-ul de 30s al cron-job.org → orice ping pe Render rece eșuează (503/timeout) și, după 15 eșecuri consecutive, cron-job.org dezactivează jobul. NU reactivați jobul care pinguie `/health` pe Render — se va dezactiva iar. Consecința acceptată: utilizatorii prind un cold start de ~40s la prima folosire din zi (aplicația reîncearcă automat — UX lent, NU eroare). Singurul fix pentru zero cold start: Render Starter $7/lună.
- `/health` (GET+HEAD, cu ping Supabase intern) rămâne pentru verificări manuale, dar NU mai e ținta keep-alive-ului.
- Notificările email de la cron-job.org = monitorizare gratuită.

Verificare rapidă: `curl -H "apikey: <cheia>" "https://zjmtqitymnrmmmsfoolp.supabase.co/rest/v1/keepalive?select=id&limit=1"` (așteptat 200 + `[{"id":1}]`) și istoricul jobului din cron-job.org (trebuie verde).

## Useri Supabase
- **Admin**: `daniel.toma@totalsoft.ro` — parola NU se ține în repo (o păstrează Daniel separat; se schimbă din pagina Cont)
- Adăugare useri noi: pagina `/invite` din app (trimite email cu link, doar `@totalsoft.ro`). Acțiunea (`app/actions/invite.ts`) verifică tokenul apelantului la Supabase (`/auth/v1/user`), nu doar că există cookie-ul: un token fals, expirat sau al unui cont dezactivat primește „Sesiunea a expirat”, iar un cont din afara @totalsoft.ro nu poate invita („interzis”)
- Sau manual din Supabase Dashboard → Authentication → Users → Add user
- Invitații la traducerea live NU au cont: intră cu linkul ședinței (vezi mai jos). Un cont din afara @totalsoft.ro, făcut manual din Supabase, fără grup ales, intră singur în „Fără acces” (niciun modul), nu în grupul implicit

## Funcționalități implementate
- [x] Login/logout cu cookie HttpOnly
- [x] Proxy auth — `frontend/proxy.ts` (fostul `middleware.ts`, redenumit pentru Next 16; funcția exportată e `proxy`): verificare de expirare JWT pentru rutare
- [x] Proxy server-side pentru backend calls
- [x] Pagina Minută (upload Excel → Word + preview HTML)
- [x] Grupuri de utilizatori și acces pe module (`backend/acces.py`, `routers/grupuri.py`, pagina `/grupuri`, doar admini): un grup per utilizator; „Echipa ERP” = toate modulele (`*`, și cele viitoare), „TotalSoft” = doar Minută (grup implicit pentru utilizatorii noi), „Fără acces” = niciun modul (un cont din afara @totalsoft.ro fără grup ales intră aici, nu în grupul implicit: `acces.grup_id_al`; păstrează id-ul `invitati` al grupului „Invitați” din 21.12, redenumit o singură dată, notat în `adaugate`). Configurația e în Supabase Storage, bucket privat `config`, fișierul `grupuri.json`; la prima pornire, utilizatorii activi (conectați cel puțin o dată) intră în Echipa ERP. Se reconstruiește DOAR la 404 — o eroare de Storage nu suprascrie configurația. Admini = env `ADMIN_EMAILS` (implicit daniel.toma@totalsoft.ro). Fiecare rută de tool cere modulul ei (`cere_modul`), Repository/Acasă arată doar documentele modulelor permise; meniul și paginile se filtrează din `/api/acces/eu`.
- [x] Minută — metoda din minutele VEDAŞ (AI_Claude): transcrierea pregătită în blocuri „[hh:mm:ss] Vorbitor: text” (`skills/minuta/scripts/transcript_prep.py`, −52–55% text), reguli de redactare (`prompts/reguli_*.md`), opțiuni în pagină: marcaje [DEDUCȚIE]/[COMPLETARE]/[CLARIFICARE NEEDED] cu legendă, limba RO/EN, structura Fit-Gap pe formatul F.05 (`prompts/extract_fitgap.md`, `scripts/fitgap.py`), detaliu complet. Cele 4–5 extrageri împart prefixul context + transcript, cu cache (vezi mai jos). Varianta Free (Groq) a fost scoasă din site pe 16.10.2026, iar codul ei șters pe 09.11.2026. Verificarea cu dicționare Hunspell NU e pe site: turca are nevoie de ~700 MB RAM, Render free are 512 MB
- [x] Pagina Mockup (upload Excel → Word + HTML)
- [x] Pagina Scenarii (upload Excel → Excel output)
- [x] Pagina Repository (istoricul documentelor)
- [x] Invite useri (email link, doar @totalsoft.ro)
- [x] Auth callback pentru link-uri invite
- [x] „Am uitat parola” (16.10.2026): buton pe /login → `/login/parola-uitata` (email) → `/api/auth/recover` (Supabase `/auth/v1/recover`, `redirect_to` = `/auth/callback`, aceeași adresă aprobată ca la invitații; același mesaj și pentru adresele fără cont) → linkul din email ajunge în `/auth/callback` cu `type=recovery` → `/auth/parola-noua` → `/api/auth/reset-password` (`PUT /auth/v1/user` cu jetonul din link, min. 8 caractere) → intră direct în cont. Linkurile expirate (resetare sau invitație) duc la „Am uitat parola”. Tot așa își pot crea parola și cei invitați care n-au avut niciodată una. Textul emailului se schimbă din Supabase → Authentication → Emails.
- [x] Activare/dezactivare conturi (06.11.2026): pagina „Utilizatori și grupuri” (`/grupuri`, meniul „Utilizatori”), doar admini. Dezactivarea = ban nativ Supabase (`ban_duration`), deci contul e refuzat la login și la reînnoirea sesiunii; `auth.verify_token` respinge și tokenurile emise înainte de blocare și golește cache-ul de sesiuni (`uita_utilizatorul`). Nu te poți dezactiva singur, iar adminii (ADMIN_EMAILS) nu se dezactivează din UI. Login, proxy și pagina de parolă nouă arată „cont dezactivat”, nu „parolă incorectă”.
- [x] **Un singur drum spre Claude** (09.11.2026) — `backend/claude.py`, folosit de TOATE modulele (Minută, Scenarii, Mockup, Scop CORE, Training, „On this day”). Model `claude-opus-5-5`, efort explicit per apel, streaming (răspunsurile lungi cu gândire depășesc pragul SDK-ului pentru apeluri clasice), fallback la refuz pe server (`fallbacks: "default"`), răspunsul citit după tipul blocului (pe Opus 5.5 gândirea e mereu pornită și vine prima — `content[0].text` ar fi gol). Variantele gratuite (Groq, Mistral, `llm_client.py`) au fost scoase; Mockup și Scop CORE rulează acum tot pe Claude. **Minuta**: prefixul comun (context + transcript, 44–86k tokeni pe ședințe reale) e încălzit cu `max_tokens=0` înaintea extragerilor paralele, care apoi îl citesc din cache (fără încălzire, cererile paralele plătesc toate prețul întreg). Efortul e același la toate extragerile — face parte din cheia de cache. **Scop CORE `/propune`** e job în fundal (răspunsul copiază verbatim documentul și depășea limita proxy-ului). Versiunile din `requirements.txt` sunt fixate exact (producția instala ultima versiune la fiecare build — anthropic 2.x folosește `httpx2`). Teste: `conftest.py` blochează orice apel Claude nesimulat; `test_claude.py` verifică forma cererii pe fir cu SDK-ul real.
- [x] Erori pe înțeles + jurnal (09.11.2026): orice generare eșuată trece prin `jobs.esueaza` → erorile Claude se traduc (`ai_errors.mesaj_pentru_utilizator`), cele de document își păstrează mesajul; fiecare eșec intră în `jurnal.py` (Storage `config/jurnal_erori.json`, ultimele 200), vizibil adminului în pagina Utilizatori. Diagnosticul din Cont trece pe același drum ca generările și face și o probă de cache.
- [x] **Joburile pe un singur drum + consum Claude** (09.11.2026): fiecare generare în fundal rulează prin `jobs.ruleaza(job_id, lucrare, mesaj=, efort=)` — `lucrare` întoarce câmpurile jobului, iar `ruleaza` termină jobul, trece eșecul prin `esueaza` și notează consumul. Documentele ajung în Repository și în pagină prin `jobs.livreaza` (upload + base64); în teste se simulează `storage.upload_file`, nu cel din router. `claude.numara()` adună tokenii tuturor apelurilor din generare (și din `asyncio.gather`) într-un `claude.Consum`, cu cost estimat după `claude.PRETURI_USD`; `consum.py` le păstrează în Storage (`config/consum.json`, ultimele 2000), iar adminul le vede în Utilizatori → Consum Claude (`GET /acces/consum?zile=`), pe modul, pe coleg și una câte una. „Verifică acum” și „On this day” se notează și ele. **Efortul impus**: `numara(efort)` trece peste efortul fiecărui modul (inclusiv la încălzirea cache-ului); pe Minută, adminul îl alege din pagină (câmpul `efort`, ignorat pentru ceilalți) — pentru comparația low/medium. Un singur parser JSON: `claude.parse_json(text, repara=)` (Scenarii cu `repara=False`: un lot ciobit se sare); doar `scop_core/extractie._parseaza` rămâne strict, intenționat.
- [x] **Fără pas de estimare** (09.11.2026): Mockup și Scenarii primesc direct `{storage_path, filename}` pe `/generate`; fișierul se verifică pe loc (`verifica_fisierul` / `verifica_specificatia`, 422 imediat), apoi jobul pornește. Estimările (`save_estimate`/`pop_estimate`) au fost șterse.
- [x] **Ergonomie comună** (09.11.2026): paginile de generare folosesc `frontend/lib/generare.ts` — `useGenerare` (încărcare, job, urmărire, rezultat, renunțare), `incarcaFisier` (limita de 50MB + o reîncercare la cold start; singura copie) și `anuntaTerminarea` (titlul tabului „✓ Gata — Minută” când tabul e în fundal, plus notificare dacă utilizatorul a permis-o din spinner). `components/Etape.tsx` = același parcurs pe toate modulele; `ToolCard` arată ultimele 3 documente (fostul panou „Recent” de 120px a fost șters). Scop CORE pornește cu „Ce vrei să faci?” în loc de trei taburi.
- [x] **Asistent Minută 1.2 (alpha, 16.11.2026)** — modulul `asistent-minuta`, vizibil doar adminilor (`acces.MODULE_DOAR_ADMIN`, deschis din env `MODULE_PENTRU_TOTI`). Pagina `/asistent-minuta` (pregătire → în ședință → după ședință) + `/asistent-minuta/prototip` = prototipul 1.0 pre-alpha (mockup v6 din `public/asistent-minuta/prototip-v1.0.html`). Sunetul: browserul (getUserMedia + getDisplayMedia, worklet `public/asistent-minuta/pcm-worklet.js`) → Soniox direct prin WebSocket (`stt-rt-v6`, cheie temporară din `POST /asistent-minuta/sesiuni/{id}/soniox`) și înregistrarea pe bucăți direct în Storage (bucket privat `asistent`, NU `documents`). Live, pagina trimite la ~10 s `POST …/live` (frazele noi + evenimentele) și primește în același răspuns cardurile, discuția, vorbitorii (`ver`/`ack`, resincronizare după restart). Scanarea Claude (o cerere, schemă JSON, cache pe blocuri care doar cresc) la ≥90 s și ≥150 cuvinte. După ședință: Soniox asincron (`stt-async-v6`) pe înregistrarea reunită, vorbitorii potriviți pe timp, minuta prin funcțiile din `pipelines/minuta_pipeline.py` (nemodificat) + regulile asistentului, comparația cu minuta din VTT. Înregistrări încărcate: convertite în browser (mediabunny) sau VTT. Manualele CORE (confidențiale) NU sunt în git: adminul le încarcă din pagină, textul stă în `asistent/_manuale/`. Cod: `backend/asistent/*`, `routers/asistent_minuta.py`, `frontend/components/asistent/*`, `frontend/lib/asistent/*`. Proxy-ul acceptă și PATCH.
- [x] **Traducere live pentru invitați, prin link, fără cont (22.12.2026; prima variantă, din 21.12, cerea cont și grupul „Invitați”)** — gazda, într-o ședință live din Asistent Minută, deschide din butonul „👥 Invitați” un link (`POST /asistent-minuta/sesiuni/{id}/link`; „Link nou” = același POST, „Oprește” = `DELETE`) și îl dă oamenilor. Din același panou îl poate trimite pe email (23.12.2026): scrie adresele, iar pagina deschide Outlook cu mesajul gata scris (`frontend/lib/asistent/invitatieEmail.ts`: destinatarii separați cu „;”, cum cere Outlook, subiectul ședinței, linkul și câte un rând RO/EN/TR; testele în `frontend/teste/invitatieEmail.test.ts`). `mailto:` pleacă dintr-un iframe ascuns, nu dintr-un link obișnuit: acela pornește în ședința live `beforeunload`, deci „Părăsești site-ul?”. Dacă linkul nu era deschis, se deschide întâi; când serverul răspunde după mai mult de ~5 s, browserul nu mai lasă să se deschidă Outlook din același clic, așa că pagina cere al doilea clic. Adresele nu ajung la server. Linkul e `/live#s=<ședința>&c=<cod>`: ședința și codul stau după „#”, deci nu ajung la server cu pagina; `proxy.ts` lasă `/live` publică. Invitatul își scrie numele (opțional) și își alege limba (TR/EN/RO), fără să schimbe ce văd gazda sau ceilalți; pagina (`components/asistent/TraducereInvitat.tsx`) vorbește în limba aleasă. Cu bifa „două limbi” (23.12.2026) pagina se împarte în două coloane, fiecare cu limba ei, alăturate pe calculator și una sub alta pe telefon; coloanele nu arată niciodată aceeași limbă (limba celeilalte le schimbă între ele: `frontend/lib/asistent/limbiInvitat.ts`), pagina vorbește în limba primei, iar dispozitivul ține minte alegerea. Fiecare limbă de pe ecran are bucla ei de citire, cu același bilet (`frontend/lib/asistent/citireInvitat.ts`), și trimite la fiecare citire și `limbi=tr,en`: serverul ține pentru fiecare invitat lista lui (`invitati.coloane`; limba citită intră mereu, cel mult două), deci o coloană închisă nu mai e cerută de la citirea următoare, iar o pagină veche, fără `limbi`, merge ca înainte. Gazda vede în listă ambele limbi ale invitatului; costul rămâne pe limbă, nu pe om. Codul (`secrets.token_urlsafe(18)`) se salvează cu ședința (`s["link"]`, ca invitații să reintre după un restart Render) și dispare la încheiere; despre invitați NU se salvează nimic: numele, limba și prezența stau în memoria backend-ului (`backend/asistent/invitati.py`) și se șterg la încheiere. Drumurile invitatului sunt publice (`routers/traducere_live.py`): `POST /traducere-live/link/{id}` (despre ședință) și `POST /traducere-live/link/{id}/bilet` (intrare și reînnoire, cu id-ul primit), codul în corp, nu în adresă; 404 = ședința nu e încă în memorie (pagina reîncearcă), 403 = link schimbat/oprit sau invitat scos, 410 = încheiată, 429 = peste 20 de invitați conectați. Biletul HMAC (10 minute, secret pe proces) poartă amprenta linkului, deci „Link nou” și „Oprește” îi scot pe toți la citirea următoare; „Scoate” e doar pentru biletul acelui invitat (fără cont nu există o identitate: poate reveni cu linkul ca invitat nou, iar oprirea sigură e „Link nou”). Soniox traduce un flux într-o singură limbă, așa că laptopul gazdei deschide câte un flux pentru fiecare limbă cerută de invitați, în afară de limba gazdei (`frontend/lib/asistent/invitati.ts`, `FireInvitati`, activ cât linkul e deschis; 0,18 $/oră pe limbă în plus, numărat în `cost.soniox_invitati_s`; un flux necitit 60 s se închide). Din 23.12.2026 textul ajunge la invitați imediat ce îl trimite gazda: laptopul gazdei trimite orice schimbare la primul pas liber, cel mult o dată la 250 ms (750 ms cu peste 5 invitați conectați), iar fără schimbări doar semnul de viață, la 0,8 s (`frontend/lib/asistent/trimitereInvitati.ts`); citirea invitatului trimite înapoi amprenta `v` primită la cea dinainte și `asteapta=20`, iar serverul o ține până apare ceva nou pentru limba ei (cel mult 25 s; o trezesc trimiterea gazdei, „Link nou”, „Oprește”, „Scoate” și încheierea, iar o dată pe secundă reverifică amprenta, pentru ciornă și gazda tăcută: `invitati.semn`, `invitati.asteapta`). Prezența și limbile invitatului le scrie citirea când pleacă, nu când se întoarce: pagina poate să fi renunțat între timp la ea (limbă schimbată, coloană închisă), iar limba veche ar trece din nou drept cerută (`citeste(..., inregistreaza=False)`; de aceea `MAX_ASTEPTARE_S` < `PREZENT_S`). O pagină veche, fără `asteapta`, primește răspunsul pe loc; o pagină nouă pe un server vechi (fără `v`) citește la 1 s. Măsurat local, invitatul vede fraza la 0,06 s după gazdă (mediana; înainte 1,1 s), cu mai puține cereri. Invitații citesc DIRECT de la Render (`/api/traducere-live/fir/{id}`, CORS pe `FRONTEND_URL`), ca să nu consume invocările Vercel (~108k pe o ședință de 6 ore cu 4 invitați, la o citire pe secundă); invitatul n-are proxy de rezervă (n-are cont), gazda trece pe proxy 5 minute dacă apelul direct cade (`frontend/lib/asistent/fir.ts`). Invitatul vede textul de când a intrat, fără numele vorbitorilor, și nimic după încheiere. Starea din memorie cere un singur proces uvicorn (fără `--workers`). Teste: `tests/test_asistent_invitati.py`.
- [x] Listarea documentelor e ținută 60s în memorie (`storage.list_files`), golită la `upload_file`/`delete_file` — pagina Acasă se reîmprospătează la 30s pe fiecare tab.

## Probleme rezolvate (să nu se repete)

### 1. Non-ISO-8859-1 fetch header (browser)
React 19 Server Actions → `window.fetch` cu header non-ASCII. **Fix**: form HTML nativ + Route Handler.

### 2. JWT ES256 vs HS256 în middleware
Supabase emite ES256, middleware verifica HS256 → mereu redirect la login. **Fix**: decode local fără verificare semnătură.

### 3. BOM în env vars Vercel
PowerShell `echo` adaugă UTF-16 BOM → fetch header ByteString error. **Fix**: `printf` din Bash.

### 4. `createRemoteJWKSet` în Edge Runtime
Face network call la init → crash middleware. **Fix**: eliminat, folosit decode local.

### 5. Proxy fără try/catch
Backend down → exception neprinsă → 500 cu body gol → frontend `res.json()` fails. **Fix**: try/catch în proxy, returnează `{ detail: msg }` cu 502.
