import "server-only";
import { domainToASCII } from "node:url";
import { z } from "zod";
import type { Lead } from "./leads";
import {
  MAXLANGD,
  saneraRegnr,
  tvattaRad,
  tvattaText,
  valideraEpost,
  valideraLangd,
  valideraMiltal,
  valideraObligatorisk,
  valideraPris,
  valideraRegnr,
  valideraTelefon,
} from "./leadvalidering";

/**
 * Server-side lead-validering (zod) — auktoritativ. Reglerna och de svenska
 * felmeddelandena kommer från lib/leadvalidering.ts (delas med klienten); här
 * komponeras de per formulärtyp till ett schema. Server-only så att zod aldrig
 * hamnar i klientbundlen.
 */

type Regel = (v: string) => string | null;

const FEL_OGILTIGT = "Ogiltigt värde.";
const FEL_FOR_LANG = "Texten är för lång.";
const FEL_EPOST = "Ange en giltig e-postadress.";
const FEL_SAMTYCKE = "Du behöver godkänna att vi sparar dina uppgifter.";

/**
 * Tak för rådata innan tvätten (regex) körs — annars kan ett fält på flera MB
 * (upp till bodySizeLimit) bränna CPU innan längdreglerna ens kommer till tals.
 * Rymmer 4000 tecken fritext även om varje radbrytning skickas som \r\n.
 * Formulären har maxLength, så en människa når aldrig hit.
 */
const MAX_RADATA = 10_000;

/** Fälten som läses ur FormData. Övriga (dt, webbplats, bilder, Next-interna) ignoreras här. */
const FALT = [
  "formtyp",
  "fornamn",
  "namn",
  "telefon",
  "epost",
  "arende",
  "meddelande",
  "regnr",
  "miltal",
  "pris",
  "samtycke",
] as const;

const siffror = (v: string) => v.replace(/\D/g, "");

/**
 * Textfält: avvisar allt som inte är EN sträng (fil, upprepat fält), tvättar
 * värdet och kör reglerna i ordning. Första felet vinner, så varje fält får
 * högst ett felmeddelande — det formulären är byggda för.
 */
function falt(tvatt: (v: string) => string, ...regler: Regel[]) {
  return z
    .string({ error: FEL_OGILTIGT })
    .max(MAX_RADATA, { error: FEL_FOR_LANG })
    .transform((radata, ctx) => {
      const v = tvatt(radata);
      for (const regel of regler) {
        const fel = regel(v);
        if (fel) {
          ctx.addIssue({ code: "custom", message: fel });
          return z.NEVER;
        }
      }
      return v;
    });
}

/** Regel som bara körs när fältet är ifyllt (valfria fält). */
const valfri =
  (regel: Regel): Regel =>
  (v) =>
    v ? regel(v) : null;

/** zod:s praktiska e-postregex — stoppar listor, visningsnamn och kommatecken (reply_to). */
const striktEpost: Regel = (v) => (z.regexes.email.test(v) ? null : FEL_EPOST);

/**
 * E-post: som enradstext, men en domän med å/ä/ö (IDN) skrivs om till punycode
 * (kalle@åkeri.se → kalle@xn--keri-poa.se). Chromium skickar redan punycode,
 * Firefox/Safari skickar Unicode — utan detta underkändes de av regexen ovan.
 * Punycode-formen fungerar dessutom som reply_to hos alla mejlservrar.
 */
function tvattaEpost(v: string): string {
  const e = tvattaRad(v);
  const at = e.lastIndexOf("@");
  const doman = e.slice(at + 1);
  const arIdn =
    at > 0 &&
    /^[\p{L}\p{M}\p{N}.-]+$/u.test(doman) &&
    !/^[A-Za-z0-9.-]+$/.test(doman);
  if (!arIdn) return e;
  const ascii = domainToASCII(doman);
  return ascii ? `${e.slice(0, at)}@${ascii}` : e;
}

const telefon = falt(tvattaRad, valideraTelefon);
const valfriEpost = falt(tvattaEpost, valfri(valideraEpost), valfri(striktEpost));
const meddelande = falt(tvattaText, (v) =>
  valideraLangd(v, MAXLANGD.fritext, "Meddelandet"),
);
const samtycke = z.literal("on", { error: FEL_SAMTYCKE });

const schema = z.discriminatedUnion("formtyp", [
  z.object({
    formtyp: z.literal("kontakt"),
    fornamn: falt(
      tvattaRad,
      (v) => valideraObligatorisk(v, "förnamn"),
      (v) => valideraLangd(v, MAXLANGD.namn, "Förnamnet"),
    ),
    telefon,
    epost: falt(tvattaEpost, valideraEpost, striktEpost),
    arende: falt(
      tvattaText,
      (v) => valideraObligatorisk(v, "ditt ärende"),
      (v) => valideraLangd(v, MAXLANGD.fritext, "Ärendet"),
    ),
    samtycke,
  }),
  z.object({
    formtyp: z.literal("formedling"),
    regnr: falt(tvattaRad, valideraRegnr),
    miltal: falt(tvattaRad, valideraMiltal),
    telefon,
    epost: valfriEpost,
    meddelande,
    samtycke,
  }),
  z.object({
    formtyp: z.literal("salj"),
    regnr: falt(tvattaRad, valideraRegnr),
    // Valfria tal: utan siffror räknas fältet som tomt (som tidigare).
    miltal: falt(tvattaRad, (v) => (siffror(v) ? valideraMiltal(v) : null)),
    pris: falt(tvattaRad, (v) => (siffror(v) ? valideraPris(v) : null)),
    telefon,
    namn: falt(tvattaRad, (v) => valideraLangd(v, MAXLANGD.namn, "Namnet")),
    epost: valfriEpost,
    meddelande,
    samtycke,
  }),
]);

/** Validerat formulär → Lead. Tomma valfria fält utelämnas. */
function tillLead(d: z.output<typeof schema>): Lead {
  switch (d.formtyp) {
    case "kontakt":
      return {
        typ: "kontakt",
        fornamn: d.fornamn,
        telefon: d.telefon,
        epost: d.epost,
        arende: d.arende,
      };
    case "formedling":
      return {
        typ: "formedling",
        regnr: saneraRegnr(d.regnr),
        miltal: siffror(d.miltal),
        telefon: d.telefon,
        ...(d.epost ? { epost: d.epost } : {}),
        ...(d.meddelande ? { meddelande: d.meddelande } : {}),
      };
    case "salj": {
      const miltal = siffror(d.miltal);
      const onskatPris = siffror(d.pris);
      return {
        typ: "salj",
        regnr: saneraRegnr(d.regnr),
        telefon: d.telefon,
        ...(miltal ? { miltal } : {}),
        ...(onskatPris ? { onskatPris } : {}),
        ...(d.namn ? { namn: d.namn } : {}),
        ...(d.epost ? { epost: d.epost } : {}),
        ...(d.meddelande ? { meddelande: d.meddelande } : {}),
      };
    }
  }
}

export type LeadTolkning =
  | { ok: true; lead: Lead }
  /** Okänd/manipulerad formtyp — inget fält att peka på. */
  | { ok: false; okandTyp: true }
  | { ok: false; okandTyp: false; fel: Record<string, string> };

/**
 * Tolkar och validerar ett lead-formulär. `fel` har samma nycklar (fältnamn)
 * och meddelanden som formulären renderar under respektive fält.
 */
export function tolkaLead(formData: FormData): LeadTolkning {
  const indata: Record<string, unknown> = {};
  for (const namn of FALT) {
    const varden = formData.getAll(namn);
    // Saknat fält = tom sträng (som tidigare). Fil eller upprepat fält lämnas
    // orört så att z.string() avvisar det.
    indata[namn] =
      varden.length === 0 ? "" : varden.length === 1 ? varden[0] : varden;
  }

  const resultat = schema.safeParse(indata);
  if (resultat.success) return { ok: true, lead: tillLead(resultat.data) };

  const fel: Record<string, string> = {};
  for (const issue of resultat.error.issues) {
    const nyckel = issue.path[0];
    if (typeof nyckel !== "string" || nyckel === "formtyp") {
      return { ok: false, okandTyp: true };
    }
    fel[nyckel] ??= issue.message;
  }
  return { ok: false, okandTyp: false, fel };
}
