import { klientIp, skapaBegransare } from "@/lib/ratelimit";

/**
 * Tar emot CSP-överträdelser från Report-Only-policyn (lib/csp.ts) och loggar
 * en kompakt rad per överträdelse med `console.warn("[csp]", …)` → syns i
 * Vercel-loggarna. Endpointen är publik, så:
 *  - bara rapport-content-types och max 256 KB body,
 *  - rate limit per IP och globalt per instans, plus högst några loggrader
 *    per unik överträdelse (mot loggflod),
 *  - fälten trunkeras och rensas från kontrolltecken (logginjektion), och
 *    query/fragment strippas från URL:er — de kan bära t.ex. telefonnummer
 *    från /salj-din-bil?tel=…,
 *  - svaret är alltid ett tomt 204, så avsändaren inte lär sig något.
 */

// Chromium skickar report-to-rapporter i klump (en POST per minut med många
// rapporter, var och en med hela policyn, ~2 KB). En för liten gräns slänger
// hela klumpen — och loggen blir tyst just när allowlisten har flest luckor.
// Rate limits + högst 20 tolkade / 5 loggade per anrop håller kostnaden nere.
const MAX_BYTES = 256 * 1024;
/** Max loggade överträdelser per anrop (report-to skickar flera i klump). */
const MAX_PER_ANROP = 5;
const TYPER = [
  "application/csp-report", // report-uri (Firefox, Safari)
  "application/reports+json", // report-to (Chromium)
  "application/json",
];

const perIp = skapaBegransare({ fonsterMs: 60_000, max: 20 });
const globalt = skapaBegransare({ fonsterMs: 60_000, max: 100, maxNycklar: 1 });
// Samma överträdelse (direktiv + blockerad källa) loggas högst 5 ggr / 10 min.
const perOvertradelse = skapaBegransare({
  fonsterMs: 10 * 60_000,
  max: 5,
  maxNycklar: 1000,
});

type Overtradelse = {
  dokument?: string;
  blockerad?: string;
  direktiv?: string;
  lage?: string;
  kalla?: string;
  rad?: number;
  kolumn?: number;
  prov?: string;
};

const tomt = () => new Response(null, { status: 204 });

export async function POST(request: Request): Promise<Response> {
  const typ = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!TYPER.includes(typ)) return tomt();
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) {
    return tomt();
  }
  if (perIp(klientIp(request.headers)) || globalt("alla")) return tomt();

  const text = await lasMax(request, MAX_BYTES);
  if (text === null) return tomt();

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return tomt();
  }

  const sedda = new Set<string>();
  for (const o of tolkaRapporter(data)) {
    const nyckel = `${o.direktiv}|${o.blockerad}`;
    if (sedda.has(nyckel) || sedda.size >= MAX_PER_ANROP) continue;
    sedda.add(nyckel);
    if (perOvertradelse(nyckel)) continue;
    console.warn("[csp]", JSON.stringify(o));
  }
  return tomt();
}

/** Läser bodyn som text, men avbryter (null) så fort den passerar `max` byte. */
async function lasMax(request: Request, max: number): Promise<string | null> {
  if (!request.body) return null;
  const lasare = request.body.getReader();
  const delar: Uint8Array[] = [];
  let langd = 0;
  try {
    for (;;) {
      const { done, value } = await lasare.read();
      if (done) break;
      langd += value.byteLength;
      if (langd > max) {
        await lasare.cancel().catch(() => {});
        return null;
      }
      delar.push(value);
    }
  } catch {
    return null;
  }
  return new TextDecoder().decode(Buffer.concat(delar));
}

const arObjekt = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Båda rapportformaten → samma form:
 *  - report-uri: `{ "csp-report": { "document-uri", "blocked-uri", … } }`
 *  - report-to:  `[{ type: "csp-violation", body: { documentURL, … } }, …]`
 */
function tolkaRapporter(data: unknown): Overtradelse[] {
  if (arObjekt(data) && arObjekt(data["csp-report"])) {
    const r = data["csp-report"];
    return [
      rensa({
        dokument: r["document-uri"],
        blockerad: r["blocked-uri"],
        direktiv: r["effective-directive"] ?? r["violated-directive"],
        lage: r["disposition"],
        kalla: r["source-file"],
        rad: r["line-number"],
        kolumn: r["column-number"],
        prov: r["script-sample"],
      }),
    ];
  }
  if (Array.isArray(data)) {
    return data
      .slice(0, 20)
      .filter(
        (r): r is { body: Record<string, unknown> } =>
          arObjekt(r) && r.type === "csp-violation" && arObjekt(r.body),
      )
      .map(({ body: b }) =>
        rensa({
          dokument: b.documentURL,
          blockerad: b.blockedURL,
          direktiv: b.effectiveDirective,
          lage: b.disposition,
          kalla: b.sourceFile,
          rad: b.lineNumber,
          kolumn: b.columnNumber,
          prov: b.sample,
        }),
      );
  }
  return [];
}

function rensa(o: Record<keyof Overtradelse, unknown>): Overtradelse {
  return {
    dokument: url(o.dokument),
    blockerad: url(o.blockerad),
    direktiv: text(o.direktiv, 40),
    lage: text(o.lage, 10),
    kalla: url(o.kalla),
    rad: tal(o.rad),
    kolumn: tal(o.kolumn),
    prov: text(o.prov, 40),
  };
}

/** Sträng utan kontroll-/formattecken (radbrytningar, bidi m.m.), trunkerad. */
function text(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const ren = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, max);
  return ren || undefined;
}

/**
 * URL → origin + path (ingen query/fragment). Nyckelord som "inline"/"eval"
 * och scheman som data:/blob: behålls som de är (utan innehåll).
 */
function url(v: unknown): string | undefined {
  const s = text(v, 2048);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return u.protocol;
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return s.slice(0, 40);
  }
}

function tal(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(Math.max(Math.trunc(v), 0), 1e7)
    : undefined;
}
