/**
 * Lead-kärna (M2). Bygger strukturerade mejl (ämnesprefix + plaintext + enkel
 * HTML-tabell) och levererar dem via Resends HTTP-API. Anropas endast från
 * server (Server Action) — läser hemliga env-variabler.
 *
 * Ämnesprefixen ([Kontakt]/[Förmedla]/[Sälj]) är avsiktligt stabila så att
 * Gmail-filter kan sortera automatiskt till etiketter.
 *
 * Mottagare och avsändare kommer ENDAST från env (LEAD_TILL/LEAD_FRAN) — inget
 * formulärfält kan påverka to/from/cc/bcc. Kundens e-post används bara som
 * reply_to och är redan validerad av lib/leadschema.ts.
 */

import "server-only";
import { z } from "zod";
import {
  formateraRegnr,
  formateraTal,
  formateraTelefon,
  tvattaRad,
} from "./leadvalidering";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const RESEND_TIMEOUT_MS = 10_000;
const MAX_AMNE = 150;

export type Lead =
  | {
      typ: "kontakt";
      fornamn: string;
      telefon: string;
      epost: string;
      arende: string;
    }
  | {
      typ: "formedling";
      regnr: string;
      miltal: string;
      telefon: string;
      epost?: string;
      meddelande?: string;
    }
  | {
      typ: "salj";
      regnr: string;
      miltal?: string;
      onskatPris?: string;
      telefon: string;
      namn?: string;
      epost?: string;
      meddelande?: string;
    };

type Rad = [etikett: string, varde: string];

/** Mejlbilaga (bild) — base64-innehåll, som Resends attachments-format. */
export type Bilaga = { filename: string; content: string };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Ämnesrad per leadtyp — prefixet driver Gmail-filtren. */
function byggAmne(lead: Lead): string {
  switch (lead.typ) {
    case "kontakt":
      return `[Kontakt] ${lead.fornamn} · ${formateraTelefon(lead.telefon)}`;
    case "formedling":
      return `[Förmedla] ${formateraRegnr(lead.regnr)} · ${formateraTelefon(lead.telefon)}`;
    case "salj":
      return `[Sälj] ${formateraRegnr(lead.regnr)} · ${formateraTelefon(lead.telefon)}`;
  }
}

/**
 * Ämnesraden blir ett mejlhuvud: en rad utan kontrolltecken (inga CR/LF) och
 * längdbegränsad. Klipps per tecken (inte UTF-16-enhet) så att emoji inte
 * delas mitt itu.
 */
function saneraAmne(s: string): string {
  return Array.from(tvattaRad(s)).slice(0, MAX_AMNE).join("");
}

/** Fält-för-fält-rader per leadtyp (tomma valfria fält utelämnas). */
function byggRader(lead: Lead): Rad[] {
  switch (lead.typ) {
    case "kontakt":
      return [
        ["Förnamn", lead.fornamn],
        ["Telefon", formateraTelefon(lead.telefon)],
        ["E-post", lead.epost],
        ["Ärende", lead.arende],
      ];
    case "formedling":
      return [
        ["Registreringsnummer", formateraRegnr(lead.regnr)],
        ["Miltal", `${formateraTal(lead.miltal)} mil`],
        ["Telefon", formateraTelefon(lead.telefon)],
        ...(lead.epost ? ([["E-post", lead.epost]] as Rad[]) : []),
        ...(lead.meddelande
          ? ([["Meddelande", lead.meddelande]] as Rad[])
          : []),
      ];
    case "salj":
      return [
        ["Registreringsnummer", formateraRegnr(lead.regnr)],
        ...(lead.miltal
          ? ([["Miltal", `${formateraTal(lead.miltal)} mil`]] as Rad[])
          : []),
        ...(lead.onskatPris
          ? ([["Önskat pris", `${formateraTal(lead.onskatPris)} kr`]] as Rad[])
          : []),
        ["Telefon", formateraTelefon(lead.telefon)],
        ...(lead.namn ? ([["Namn", lead.namn]] as Rad[]) : []),
        ...(lead.epost ? ([["E-post", lead.epost]] as Rad[]) : []),
        ...(lead.meddelande
          ? ([["Meddelande", lead.meddelande]] as Rad[])
          : []),
      ];
  }
}

const TITEL: Record<Lead["typ"], string> = {
  kontakt: "Nytt kontaktmeddelande",
  formedling: "Ny förmedlingsförfrågan",
  salj: "Ny säljförfrågan",
};

function byggMejl(lead: Lead): { subject: string; text: string; html: string } {
  const rader = byggRader(lead);
  const tid = new Date().toLocaleString("sv-SE", {
    timeZone: "Europe/Stockholm",
  });

  const text =
    `${TITEL[lead.typ]}\n\n` +
    rader.map(([e, v]) => `${e}: ${v}`).join("\n") +
    `\n\nMottaget: ${tid}`;

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;color:#1c1f26;max-width:560px">
      <h2 style="margin:0 0 16px;font-size:18px">${escapeHtml(TITEL[lead.typ])}</h2>
      <table style="border-collapse:collapse;width:100%;font-size:14px">
        ${rader
          .map(
            ([e, v]) => `
          <tr>
            <td style="padding:8px 12px;border:1px solid #e6e3db;background:#faf9f6;font-weight:600;white-space:nowrap;vertical-align:top">${escapeHtml(
              e,
            )}</td>
            <td style="padding:8px 12px;border:1px solid #e6e3db;white-space:pre-wrap">${escapeHtml(
              v,
            )}</td>
          </tr>`,
          )
          .join("")}
      </table>
      <p style="margin:16px 0 0;font-size:12px;color:#8b909c">Mottaget: ${escapeHtml(tid)}</p>
    </div>`;

  return { subject: saneraAmne(byggAmne(lead)), text, html };
}

/** EN e-postadress — inga listor, inget visningsnamn. */
function giltigAdress(v: string): boolean {
  return v.length <= 254 && z.regexes.email.test(v);
}

/**
 * Avsändare: "adress", "Namn <adress>" eller "\"Namn\" <adress>" (Resends
 * format). Citerat visningsnamn tillåts så att ett befintligt Vercel-värde som
 * `"Johnsson Bilcenter" <leads@…>` inte plötsligt fäller alla leads.
 */
function giltigAvsandare(v: string): boolean {
  const m = v.match(/^(?:"[^"\\\r\n]{1,100}"|[^<>",;\r\n]{1,100})\s*<([^<>\s]+)>$/);
  return m ? giltigAdress(m[1]) : giltigAdress(v);
}

/**
 * Läser och validerar lead-konfigurationen. Kastar (utan att logga värdena)
 * om något saknas eller är ogiltigt — t.ex. en kommaseparerad lista i
 * LEAD_TILL, som annars skulle skicka leads till flera mottagare.
 */
function lasKonfig(): { key: string; till: string; fran: string } {
  const key = process.env.RESEND_API_KEY?.trim();
  const till = process.env.LEAD_TILL?.trim();
  const fran = process.env.LEAD_FRAN?.trim();
  if (!key || !till || !fran) {
    throw new Error(
      "Lead-konfiguration saknas (RESEND_API_KEY/LEAD_TILL/LEAD_FRAN).",
    );
  }
  if (!giltigAdress(till)) {
    throw new Error("LEAD_TILL måste vara EN giltig e-postadress.");
  }
  if (!giltigAvsandare(fran)) {
    throw new Error('LEAD_FRAN måste vara "adress" eller "Namn <adress>".');
  }
  return { key, till, fran };
}

/** Kundens e-post (om angiven) → Reply-To så handlaren kan svara direkt. */
function kundEpost(lead: Lead): string | undefined {
  return lead.typ === "kontakt" ? lead.epost : lead.epost || undefined;
}

/**
 * Skickar leaden som mejl via Resend. Kastar vid saknad/ogiltig konfiguration,
 * timeout eller icke-2xx-svar så att Server Action kan visa ett felläge.
 */
export async function skickaLead(
  lead: Lead,
  bilagor: Bilaga[] = [],
): Promise<void> {
  const { key, till, fran } = lasKonfig();
  const { subject, text, html } = byggMejl(lead);
  const replyTo = kundEpost(lead);

  const res = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fran,
      to: [till],
      subject,
      text,
      html,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(bilagor.length ? { attachments: bilagor } : {}),
    }),
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
  });

  if (!res.ok) {
    const info = await res.text().catch(() => "");
    throw new Error(`Resend-fel ${res.status}: ${info.slice(0, 300)}`);
  }
}
