import type { NextConfig } from "next";
import { RAPPORT_ENDPOINTS, reportOnlyCsp, skarpCsp } from "./lib/csp";

/**
 * 301/308-redirects från gamla Framer-URL:er → nya sökvägar.
 *
 * VIKTIGT: Next matchar `source` SKIFTLÄGESOKÄNSLIGT (path-to-regexp default).
 * Därför:
 *  1. Räcker EN post per gammal URL oavsett Framers versaler (`/finansiering`
 *     fångar även `/Finansiering`) — inga versaldubbletter behövs.
 *  2. Får `source` (i lowercase) ALDRIG vara samma som `to`, annars loopar den.
 *     `/Om-oss → /om-oss` gjorde just det (fångade även korrekta /om-oss) → togs
 *     bort. `/Om-oss` når /om-oss via Next-routingen i stället.
 * `permanent: true` = 308 (Google behandlar det som 301, för över ranking).
 */
const OMDIRIGERINGAR: { from: string; to: string }[] = [
  { from: "/Kontakta-oss", to: "/kontakt" },
  { from: "/Boka-ett-möte", to: "/kontakt" },
  { from: "/Sälj-din-bil", to: "/salj-din-bil" },
  { from: "/Våra-objekt", to: "/bilar" }, // hash (#/) når aldrig servern
  { from: "/Förmedling", to: "/formedling" },
  { from: "/integritets-policy", to: "/integritetspolicy" },
  { from: "/finansiering", to: "/tjanster/finansiering" },
  { from: "/garanti", to: "/tjanster/garanti" },
  { from: "/värdering", to: "/salj-din-bil" },
  { from: "/hemleverans", to: "/" },
];

// Header-namnen som konstanter: när flera poster i headers() matchar samma
// sökväg skriver den SENARE över den tidigare — men bara vid exakt samma
// stavning av nyckeln (annars skickas båda).
const CSP = "Content-Security-Policy";
const CSP_RAPPORT = "Content-Security-Policy-Report-Only";

/** Säkerhetsheaders för alla svar. CSP:n byggs i lib/csp.ts. */
const SAKERHETSHEADERS = [
  // HTTPS i 2 år. `includeSubDomains` gäller underdomäner till värden som
  // svarar (www.…). Inte `preload` — det skrivs in i webbläsarnas inbyggda
  // listor för HELA domänen och är svårt att backa ur.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Inget på sajten, i Nextlease-widgeten eller kart-iframen använder dessa.
  // (Kamera via <input type="file" capture> påverkas inte — den går via OS:et.)
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), browsing-topics=()",
  },
  // Äldre webbläsare; nyare följer CSP:ns frame-ancestors.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Reporting-Endpoints", value: RAPPORT_ENDPOINTS },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Lead-formulären bifogar bilder (komprimeras klient-side först). Höj gränsen
  // från default 1MB. OBS: Vercel kapar en Server Action-request vid 4,5 MB på
  // plattformsnivå oavsett detta värde — så vi budgeterar bilderna under det
  // klient-side (se Bildvaljare) och håller gränsen här i linje med verkligheten.
  experimental: {
    serverActions: {
      bodySizeLimit: "4.5mb",
    },
  },
  images: {
    // Så snävt som möjligt: varje mönster gör /_next/image till en öppen
    // bildskalare för de URL:erna (kostar optimeringskvot på Vercel).
    remotePatterns: [
      // Fordonsbilder från Nextlease CDN. Övriga bilder ligger lokalt
      // i /public/bilder — Framer-beroendet är avvecklat.
      {
        protocol: "https",
        hostname: "dattd4s4rdse4.cloudfront.net",
        pathname: "/Vehicles/**",
      },
      // Google-avatarerna behöver inget mönster: de renderas `unoptimized`
      // (GoogleOmdomeBadge) och går aldrig via /_next/image.
    ],
  },
  async redirects() {
    return OMDIRIGERINGAR.map(({ from, to }) => ({
      source: from,
      destination: to,
      permanent: true,
    }));
  },
  async rewrites() {
    // AI-/sökmotor-faktasida servad på /llms.html (matchar branschpraxis) men
    // implementerad som /llms-routen.
    return [{ source: "/llms.html", destination: "/llms" }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          ...SAKERHETSHEADERS,
          { key: CSP, value: skarpCsp("bas") },
          { key: CSP_RAPPORT, value: reportOnlyCsp("bas") },
        ],
      },
      // Widgetens iframe-dokument. Måste ligga EFTER bas-posten så att dess
      // CSP-värden vinner.
      {
        source: "/nextlease-embed",
        headers: [
          { key: CSP, value: skarpCsp("widget") },
          { key: CSP_RAPPORT, value: reportOnlyCsp("widget") },
        ],
      },
    ];
  },
};

export default nextConfig;
