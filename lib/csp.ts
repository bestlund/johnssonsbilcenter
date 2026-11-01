/**
 * Content Security Policy — byggs här och sätts som headers i next.config.ts.
 *
 * Två lägen:
 *  - SKARP (`Content-Security-Policy`): bara direktiv som inget vi känner till
 *    bryter mot, främst `frame-ancestors 'self'` mot clickjacking. Måste vara
 *    'self' (inte 'none') — /objekt bäddar in /nextlease-embed i en
 *    same-origin-iframe och läser dess DOM.
 *  - REPORT-ONLY (`Content-Security-Policy-Report-Only`): hela policyn.
 *    Webbläsaren blockerar inget utan rapporterar överträdelser till
 *    /api/csp-report (→ Vercel-loggarna). Görs skarp först när loggarna varit
 *    tysta ett tag — se .MD/sakerhet.md.
 *
 * Inga nonces: sidorna är statiska/ISR och nonces kräver dynamisk rendering av
 * varje sida. Därför 'unsafe-inline' för Next:s inline-skript och -stilar
 * (Next-guiden "Without Nonces").
 *
 * Två nivåer, eftersom en CSP gäller per DOKUMENT:
 *  - "bas" för alla sidor. Next byter sida med klientnavigering inom samma
 *    dokument, så den som går / → /salj-din-bil behåller startsidans policy.
 *    Allt som någon sida behöver (t.ex. bildväljarens heic2any) måste därför
 *    ligga i basen — en egen policy för formulärsidorna skulle bara gälla vid
 *    direktbesök.
 *  - "widget" för /nextlease-embed, som alltid laddas som ett eget dokument i
 *    en iframe och kör Nextleases tredjepartskod.
 */

export type Niva = "bas" | "widget";

type Policy = Record<string, string[]>;

export const CSP_RAPPORT_SOKVAG = "/api/csp-report";
/** Gruppnamnet i `Reporting-Endpoints` som `report-to` pekar på. */
const RAPPORT_GRUPP = "csp";
/** Värde för `Reporting-Endpoints`-headern (relativ URL = samma origin). */
export const RAPPORT_ENDPOINTS = `${RAPPORT_GRUPP}="${CSP_RAPPORT_SOKVAG}"`;

// Sajtens egna externa källor.
const GOOGLE_AVATARER = "https://lh3.googleusercontent.com"; // recensenternas foton
const NEXTLEASE_BILDER = "https://dattd4s4rdse4.cloudfront.net"; // fordonsbilder
const GOOGLE_MAPS = ["https://maps.google.com", "https://www.google.com"]; // kart-iframen

// Nextlease-widgeten. Källorna är tagna ur dess bundle (kopior i repot:
// embed.js = embedded.js, nl.js = huvudbundlen). embedded.js laddar Google
// Fonts + modulskript/CSS från CDN:et, som i sin tur lazy-laddar chunks.
const NEXTLEASE_EMBED = "https://embedded.nextlease.se";
const NEXTLEASE_CDN = "https://d26mvk25xm1ts5.cloudfront.net";
const NEXTLEASE_API = "https://api.nextlease.se";
// reCAPTCHA v3 (www.google.com som standard, recaptcha.net om dealern valt det).
// Path-begränsat: hela www.google.com har JSONP-endpoints som kan kringgå en CSP.
const RECAPTCHA = [
  "https://www.google.com/recaptcha/",
  "https://www.gstatic.com/recaptcha/",
  "https://recaptcha.net/recaptcha/",
  "https://www.recaptcha.net/recaptcha/",
];
// Hotjar — widgeten laddar ALLTID Nextleases eget Hotjar-konto (id 1565879 i
// nl.js), oberoende av oss. Tas den här gruppen bort blockeras det när
// policyn blir skarp (se .MD/sakerhet.md).
const HOTJAR = ["https://*.hotjar.com"];
const HOTJAR_ANSLUTNING = [...HOTJAR, "https://*.hotjar.io", "wss://*.hotjar.com"];

function basPolicy(): Policy {
  return {
    "default-src": ["'self'"],
    // 'unsafe-eval' + blob-worker: heic2any (bildväljaren) avkodar HEIC i en
    // Worker från en blob-URL och kör `new Function` där. Workern ärver
    // sidans policy.
    "script-src": ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", GOOGLE_AVATARER, NEXTLEASE_BILDER],
    "font-src": ["'self'"],
    "connect-src": ["'self'"],
    "frame-src": ["'self'", ...GOOGLE_MAPS],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'self'"],
  };
}

function widgetPolicy(): Policy {
  return {
    "default-src": ["'self'"],
    // 'unsafe-eval': widgetens vue-i18n kompilerar meddelanden med `new Function`.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      "'unsafe-eval'",
      NEXTLEASE_EMBED,
      NEXTLEASE_CDN,
      ...RECAPTCHA,
      ...HOTJAR,
    ],
    "style-src": [
      "'self'",
      "'unsafe-inline'",
      "https://fonts.googleapis.com",
      NEXTLEASE_CDN,
      ...HOTJAR,
    ],
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      NEXTLEASE_BILDER,
      NEXTLEASE_CDN,
      "https://www.gstatic.com/recaptcha/",
      ...HOTJAR,
    ],
    "font-src": [
      "'self'",
      "data:",
      "https://fonts.gstatic.com",
      NEXTLEASE_CDN,
      ...HOTJAR,
    ],
    "connect-src": [
      "'self'",
      NEXTLEASE_API,
      NEXTLEASE_CDN,
      ...RECAPTCHA,
      ...HOTJAR_ANSLUTNING,
    ],
    "frame-src": [...RECAPTCHA, ...HOTJAR],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'self'"],
  };
}

/** Lägger till källor i ett direktiv (utan dubbletter). */
function lagg(p: Policy, direktiv: string, ...kallor: string[]) {
  const nu = p[direktiv] ?? [...(p["default-src"] ?? [])];
  p[direktiv] = [...new Set([...nu, ...kallor])];
}

/** Undantag per miljö: HMR i utveckling, Vercel-toolbaren på preview. */
function medMiljo(p: Policy): Policy {
  if (process.env.NODE_ENV === "development") {
    // React använder eval för felstackar i dev; HMR går över websocket.
    lagg(p, "script-src", "'unsafe-eval'");
    lagg(p, "connect-src", "ws:");
  }
  if (process.env.VERCEL_ENV === "preview") {
    lagg(p, "script-src", "https://vercel.live");
    lagg(p, "style-src", "https://vercel.live");
    lagg(p, "img-src", "https://vercel.live", "https://vercel.com");
    lagg(p, "font-src", "https://vercel.live", "https://assets.vercel.com");
    lagg(p, "connect-src", "https://vercel.live", "wss://ws-us3.pusher.com");
    lagg(p, "frame-src", "https://vercel.live");
  }
  return p;
}

function serialisera(p: Policy): string {
  return Object.entries(p)
    .map(([direktiv, kallor]) => [direktiv, ...kallor].join(" "))
    .join("; ");
}

/** Hela policyn för `Content-Security-Policy-Report-Only`. */
export function reportOnlyCsp(niva: Niva): string {
  const p = medMiljo(niva === "widget" ? widgetPolicy() : basPolicy());
  // report-uri för Firefox/Safari, report-to för Chromium (som då ignorerar
  // report-uri).
  return `${serialisera(p)}; report-uri ${CSP_RAPPORT_SOKVAG}; report-to ${RAPPORT_GRUPP}`;
}

/**
 * Den skarpa delen. På sajten vet vi att inget använder <object>/<embed> eller
 * <base>. Widgeten kör tredjepartskod vars lazy-laddade delar vi inte sett →
 * bara frame-ancestors skarpt där; resten ligger i dess Report-Only-policy.
 */
export function skarpCsp(niva: Niva): string {
  return niva === "widget"
    ? "frame-ancestors 'self'"
    : "frame-ancestors 'self'; object-src 'none'; base-uri 'self'";
}
