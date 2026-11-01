# Säkerhetsgenomgång — Johnsson Bilcenter

**Gjord:** 2026-11-01 (branch `sakerhet/genomgang`, ej pushad)
**Syfte:** Härdning av formulär/mejl, headers/CSP, Google Places-anropet,
env-hygien och beroenden. Det här dokumentet är facit för vad som gjordes,
hur det verifierades och vad som återstår.

**Legend:** `[ ]` kvar · `[x]` klart · **P0** = före merge/deploy · **P1** =
snart efter · **P2** = vid behov · 🔒 = beslut/uppgift för Jacob.

---

## Sammanfattning

| Område | Före | Efter |
|---|---|---|
| Beroenden | Next 16.2.7 med kända **kritiska RCE** (Image Optimization) + DoS i Server Actions. 25 sårbarheter (1 kritisk, 8 höga) | Next 16.4.3. 16 moderata kvar, alla i ESLint-verktygen (dev, skeppas inte) |
| Formulär → mejl | Egen validering, escaping utan `'`, rate limit med obegränsat minne | zod-schema, maxlängder, kontroll-/bidi-tecken bort, 3 nivåer rate limit, magic bytes på bilagor, env-validerad mottagare |
| Headers | Inga | HSTS, nosniff, Referrer-Policy, Permissions-Policy, X-Frame-Options, skarp `frame-ancestors 'self'` |
| CSP | Ingen | Report-Only i två nivåer (sajt / Nextlease-widget) + `/api/csp-report` → Vercel-loggar |
| Google Places | Cachad 24 h, rå data rakt in i `src`/`href` | Samma cache + timeout, validerat Place-ID, zod-validerat svar, URL-allowlist |
| Parametrar | `/salj-din-bil?reg=a&reg=b` → 500. Godtyckligt uid i canonical/OG | Första värdet + längdtak. Bara Nextlease-UUID, annars 404 |
| Hemligheter | — | Verifierat: inga nycklar i `NEXT_PUBLIC_*`, i klientbundlen eller i git-historiken |

---

## 1. Formulär och mejl (Resend)

Alla tre formulären (kontakt, förmedling, sälj) går via **en** Server Action,
`skickaLeadAction` i `app/actions/leads.ts`. Det finns inga API-routes som
skickar mejl.

Ordning i actionen: rate limit (försök) → honeypot → tidsfälla → zod →
rate limit (giltiga) → mejltak → bilagor → Resend.

- [x] **zod** (`lib/leadschema.ts`, server-only — zod hamnar inte i
  klientbundlen). `discriminatedUnion` på `formtyp`. Samma fel-nycklar och
  svenska meddelanden som förut. Reglerna bor kvar i `lib/leadvalidering.ts`
  (delas med klienten för formatering).
  - Maxlängder: namn 100, e-post 254, ärende/meddelande 4000, telefon 30,
    regnr 12, miltal/pris 15 tecken (pris max 9 siffror). Formulären har
    matchande `maxLength`.
  - Fil eller upprepat fält i ett textfält → "Ogiltigt värde.". Rådata över
    10 000 tecken → "Texten är för lång." *innan* någon regex körs (annars
    kunde ett fält på 4 MB bränna ~0,6 s CPU per anrop).
  - Kontrolltecken (utom radbrytning/tab) och bidi-styrtecken tas bort
    ("Trojan Source" i mejlet).
  - E-post kontrolleras med zod:s regex → inga listor/komman i `reply_to`.
    Domän med å/ä/ö skrivs om till punycode (`kalle@åkeri.se` →
    `kalle@xn--keri-poa.se`), som Chromium redan gör — annars avvisades
    Firefox/Safari-användare. Å/ä/ö *före* @ avvisas fortfarande.
- [x] **HTML-escaping**: `&<>"'` escapas för varje interpolerat värde, även
  titel och tid. Ämnesraden är en rad utan kontrolltecken, max 150 tecken.
- [x] **Mottagare bara från env**: `to` byggs enbart av `LEAD_TILL`, `from`
  av `LEAD_FRAN`. Båda valideras vid varje utskick — `LEAD_TILL` måste vara
  EN adress, `LEAD_FRAN` `adress`, `Namn <adress>` eller `"Namn" <adress>`.
  Ogiltigt värde → felmeddelande i formuläret + fel i loggen (värdet loggas
  inte). Kundens e-post används bara som `reply_to`.
- [x] **Honeypot** (`webbplats`) + **tidsfälla** (`dt` < 1,5 s): inget mejl,
  och boten får nu *exakt* samma kvitto som en riktig kund (förut ett annat
  "Tack!" — botar kunde se att de fångats).
- [x] **Rate limiting** (`lib/ratelimit.ts` + `lib/spam.ts`), begränsat minne,
  IPv6 räknas per /64:
  - 20 försök / IP / 10 min (före parsning och bildhantering),
  - 5 giltiga inskick / IP / 10 min (som förut) **och** 10 / IP / dygn — så att
    en enda IP inte kan fylla taket nedan och låsa ute alla andra,
  - 60 mejl / timme / serverinstans (skyddar Resend-kvoten och inkorgen mot
    distribuerad spam). Nås taket loggas `console.error`.
- [x] **Bilagor** (`lib/bilder.ts`): magic bytes — bara JPEG/PNG/WebP,
  filändelse efter verklig typ, max 6 st och 4,5 MB totalt. En SVG/HTML med
  `image/`-MIME bifogas inte längre.
- [x] Next:s inbyggda Origin-kontroll för Server Actions (CSRF) — verifierad.

## 2. Headers och CSP

Sätts i `next.config.ts` → `headers()`. Policyerna byggs i `lib/csp.ts`.

- [x] `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  (inte `preload` — se nedan).
- [x] `X-Content-Type-Options: nosniff`
- [x] `Referrer-Policy: strict-origin-when-cross-origin`
- [x] `Permissions-Policy`: kamera, mikrofon, position, betalning, USB m.fl.
  avstängt (inget på sajten, i widgeten eller kartan använder dem; filuppladdning
  med kamera på mobilen påverkas inte).
- [x] `X-Frame-Options: SAMEORIGIN` + **skarp** `Content-Security-Policy:
  frame-ancestors 'self'`. Måste vara `'self'`, inte `'none'`: `/objekt`
  bäddar in `/nextlease-embed` i en same-origin-iframe och läser dess DOM.
  På sajten (inte widgeten) är även `object-src 'none'; base-uri 'self'` skarpa.
- [x] `poweredByHeader: false` (ingen `X-Powered-By: Next.js`).
- [x] **CSP i Report-Only**, två nivåer:
  - **bas** — hela sajten. Innehåller `'unsafe-eval'` + `worker-src blob:`
    för bildväljarens HEIC-avkodning (heic2any). CSP gäller per *dokument* och
    Next byter sida med klientnavigering, så formulärsidorna kan inte ha en
    egen policy — den skulle bara gälla vid direktbesök.
  - **widget** — `/nextlease-embed`: Nextleases CDN/API, Google Fonts,
    reCAPTCHA (path-begränsad), Nextleases Hotjar, `'unsafe-eval'` (vue-i18n).
    Allowlisten är tagen ur widgetens bundle (`nl.js`/`embed.js` i repot).
- [x] `/api/csp-report` tar emot rapporterna och loggar en `[csp]`-rad per
  överträdelse i Vercel-loggarna. Max 256 KB (Chrome skickar rapporterna i
  klump, ~2 KB styck), rate limit, högst 5 rader per anrop, query/fragment
  strippas (inga telefonnummer från `?tel=` i loggen), kontrolltecken rensas.
  Svarar alltid tomt 204. `/api/` är disallow i robots.
- [x] `images.remotePatterns` snävat: bara `dattd4s4rdse4.cloudfront.net/Vehicles/**`.
  `lh3.googleusercontent.com` borttagen — avatarerna renderas `unoptimized`, så
  mönstret gjorde bara `/_next/image` till en öppen bildskalare för alla
  Google-bilder (kostar Vercels optimeringskvot).

## 3. Google Places och parametrar

- [x] `lib/googleReviews.ts`: server-only. Place-ID från env används bara om
  det ser ut som ett Google-ID, annars den kända konstanten. URL byggs med
  URL-API, fast `languageCode=sv` och fast FieldMask.
- [x] **Caching**: Data Cache 24 h (`revalidate: 86400`, tag `google-omdomen`)
  — oförändrat ~1 anrop/dygn. Next cachar bara svar med status 200
  (verifierat i källkoden), så ett Google-fel fastnar inte i ett dygn. Nytt:
  5 s timeout och React `cache()` för ett anrop per rendering.
- [x] Svaret zod-valideras: betyg 1–5, text/namn längdbegränsade, avatarer bara
  från `lh3.googleusercontent.com`, länkar bara https till Google (de hamnar
  i `src`/`href`). Ogiltigt → reservsiffrorna, som förut.
- [x] `/objekt/[uid]`: bara Nextlease-UUID (verifierat mot export-API:t),
  annars 404. `NEXT_PUBLIC_NEXTLEASE_UID` valideras.
- [x] `/salj-din-bil`: `?reg=a&reg=b` kraschade sidan (500). Nu första
  värdet + längdtak.
- [x] `/bilar`: filterparametrar tål arrayer, långa strängar och många värden.

## 4. Hemligheter

- [x] `NEXT_PUBLIC_*` innehåller bara `SITE_URL` och Nextlease-UID — båda
  publika.
- [x] Byggt med påhittade värden för `RESEND_API_KEY`, `LEAD_TILL`,
  `LEAD_FRAN`, `GOOGLE_PLACES_API_KEY` → **noll träffar** i `.next/`
  (klientbundle, prerenderad HTML/RSC). Klientbundlen innehåller inte ens
  variabelnamnen.
- [x] `import "server-only"` i alla moduler som läser hemligheter — bygget
  fallerar om de importeras från klientkod.
- [x] Inga nycklar i git-historiken (sökt efter Resend-/Google-/GitHub-mönster).

## 5. Beroenden

- [x] `next` + `eslint-config-next` 16.2.7 → **16.4.3**, `npm audit fix`
  (utan `--force`), `zod@^4.6.7`.
- [x] `.github/dependabot.yml`: npm varje måndag, minor/patch grupperade,
  major som egna PR:er.
- Kvar: 16 moderata i ESLint-kedjan (minimatch). Audits "fix" är att
  nedgradera ESLint till v4 — gör inte det. Försvinner med nästa ESLint-/
  eslint-config-next-release (Dependabot plockar upp den).

---

## Verifiering (2026-11-01)

- `npx tsc --noEmit` grönt. `next build` grönt — samma statiska/ISR-sidor
  som före ändringen (ingen sida blev dynamisk).
- E2E mot byggd app (`next start`), Server Actionen anropad som React-klienten
  gör: fältfel med rätt meddelanden, honeypot, tidsfälla, för långa fält, fil
  och upprepat fält i textfält, e-post med komma, manipulerad formtyp,
  SVG-förklädd-som-JPEG hoppad, alla tre rate limit-nivåerna (6:e inskicket,
  21:a försöket, 31:a mejlet), främmande `Origin` avvisad.
- Headers per route via curl: exakt en skarp CSP + en Report-Only per svar,
  widgetpolicyn bara på `/nextlease-embed`.
- `/api/csp-report`: båda rapportformaten loggas, skräp/för stor body → 204
  utan logg, logginjektion neutraliserad.
- Enhetstester: lead-schema/mejl/action/rate limits/IDN (109 st, inkl.
  paritetstest mot gamla valideringen på 30 000 slumpade inmatningar och
  dygnstaket med simulerad klocka), CSP-rapport, Places-validering och
  parametrar (83 st).
- **Oberoende granskning** (separat agent, adversariell): inget kritiskt/högt.
  Två medel + fyra låga fynd — samtliga åtgärdade och omtestade:
  en IP kunde fylla mejltaket (→ dygnstak per IP), Chrome-rapportklumpar
  > 16 KB slängdes (→ 256 KB), CPU-förstärkning via jättefält (→ rådatatak),
  avslöjande botkvitto, IDN-e-post avvisad, öppen bildskalare för lh3.
- Inte testat: riktigt utskick via Resend (ingen nyckel lokalt) och widgeten
  i en riktig webbläsare med CSP-rapporter — se checklistan nedan.

---

## Kvar att göra

### Före merge/deploy · **P0**
- [ ] **P0** 🔒 Granska branchen och kör en **Vercel preview-deploy**. Testa:
  skicka ett lead per formulär (kommer mejlet fram?), HEIC-bild från iPhone,
  `/objekt` → öppna en bil → widgetens köpflöde, kartan på startsidan.
- [ ] **P0** Kontrollera på preview: `curl -sI https://<preview>/` och
  `/nextlease-embed` — headers enligt ovan (överskrivningen är verifierad mot
  Next lokalt, inte mot Vercels router).
- [ ] **P0** På preview i Chrome: DevTools → Application → Reporting API —
  syns endpointen `csp`? (Alla rapporttester hittills är syntetiska.)
- [ ] **P0** `curl -sI https://johnssonsbilcenter.se` (apex): skickas HSTS med
  `includeSubDomains` även där gäller den *alla* underdomäner — okej bara om
  apex enbart omdirigerar till www och inga underdomäner kör http.
- [ ] **P0** 🔒 Kontrollera att Vercel-env `LEAD_TILL` är EN adress och
  `LEAD_FRAN` är `adress`, `Namn <adress>` eller `"Namn" <adress>` — annars
  fallerar alla leads med felmeddelande (syns i loggen som "LEAD_TILL måste
  vara …"/"LEAD_FRAN måste vara …").

### Efter deploy · **P1**
- [ ] **P1** 🔒 **Hotjar/GDPR**: Nextlease-widgeten laddar *alltid* Nextleases
  eget Hotjar-konto (id 1565879) — sessionsinspelning av besökare på
  Johnssons sajt via tredje part. Integritetspolicyn nämner inte Hotjar och
  det finns ingen samtyckesbanner. Ta upp med Nextlease (kan det stängas av?)
  och/eller uppdatera integritetspolicyn. Vill ni blockera det: ta bort
  `HOTJAR`-grupperna i `lib/csp.ts` när CSP:n görs skarp.
  Bra att veta: iframen `/nextlease-embed` ligger på *samma origin* som
  sajten. Den isolerar CSS/JS-globaler, men inte säkerhet — Nextleases kod och
  Hotjar kör med sajtens origin och kan läsa förälderns DOM på `/objekt`.
  Widgetens CSP är det enda som begränsar dem.
- [ ] **P1** 🔒 GitHub → Settings → Code security: slå på **Dependabot alerts**
  och **Dependabot security updates** (styrs inte av `dependabot.yml`).
- [ ] **P1** Google Cloud: begränsa Places-nyckeln till **Places API (New)** +
  dagskvot/budget-alert. (HTTP-referrer-begränsning fungerar inte för
  server-anrop — anropet har ingen referrer.)
- [ ] **P1** Följ `[csp]`-raderna i Vercel-loggarna i 1–2 veckor och justera
  allowlisten i `lib/csp.ts`.

### Göra CSP:n skarp · **P2**
1. Samla rapporter 1–2 veckor (ovan). Brus från webbläsartillägg
   (`chrome-extension:`, `moz-extension:`) kan ignoreras.
2. Byt header-namnet `CSP_RAPPORT` → `CSP` för bas-policyn i `next.config.ts`
   (slå ihop med den skarpa delen till en policy). Lägg gärna till
   `upgrade-insecure-requests` (ignoreras i Report-Only).
3. Testa preview-deployn enligt P0-listan, deploya, gör sedan samma sak för
   widgetpolicyn.
4. Starkare XSS-skydd (utan `'unsafe-inline'`) kräver nonces → varje sida
   renderas dynamiskt (sämre prestanda/cache), eller Next:s experimentella SRI.
   Inte värt det för den här sajten i dag.

### Vid behov · **P2**
- [ ] **P2** Rate limiting är per serverinstans (minne). Blir spam ett verkligt
  problem: Vercel Firewall-regel (rate limit på POST mot formulärsidorna) eller
  Upstash Redis i `lib/ratelimit.ts`.
- [ ] **P2** HSTS `preload`: först när *alla* underdomäner till
  johnssonsbilcenter.se garanterat kör HTTPS — svårt att backa ur.
- [ ] **P2** `npm run lint` har fel som fanns före den här ändringen: vendor-
  kopian `nl.js` (lägg den i `globalIgnores` i `eslint.config.mjs`) och två
  React-hooks-fel (`set-state-in-effect`) i `SiteHeader.tsx` och `HeroSok.tsx`
  (samma plugin-version på master — de är inte nya).
- [ ] **P2** `.env.example` har en personlig e-postadress som exempelvärde för
  `LEAD_TILL` — byt till en platshållare om repot ska delas.
