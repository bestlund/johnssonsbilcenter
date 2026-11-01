"use server";

import { headers } from "next/headers";
import { skickaLead, type Bilaga } from "@/lib/leads";
import { processaBilder } from "@/lib/bilder";
import type { LeadState } from "@/lib/leadstate";
import { tolkaLead } from "@/lib/leadschema";
import { klientIp } from "@/lib/ratelimit";
import {
  forSnabb,
  forsokBegransat,
  inskickBegransat,
  mejltakNatt,
} from "@/lib/spam";

const FEL_ALLMANT =
  "Något gick fel när meddelandet skulle skickas. Ring oss gärna på 073-302 90 19 så hjälper vi dig.";
const FEL_FALT = "Kontrollera de markerade fälten och försök igen.";
const FEL_RATE =
  "Du har skickat flera förfrågningar nyss. Vänta en liten stund och försök igen, eller ring oss på 073-302 90 19.";
const FEL_BELASTNING =
  "Vi tar just nu emot ovanligt många förfrågningar. Försök igen om en stund, eller ring oss på 073-302 90 19.";

/**
 * Svaret vid lyckat inskick. Bots (honeypot/tidsfälla) får exakt samma svar,
 * så att de inte kan se att de blockerats.
 */
const KVITTO: LeadState = {
  ok: true,
  fel: {},
  meddelande: "Tack! Vi har tagit emot din förfrågan och återkommer så snart vi kan.",
};

/**
 * En enda action för alla lead-formulär. Diskriminerar på det dolda
 * `formtyp`-fältet, validerar per typ (auktoritativt på servern, zod-schemat i
 * lib/leadschema.ts) och skickar ett strukturerat mejl. Returnerar `LeadState`
 * som formulären renderar.
 */
export async function skickaLeadAction(
  _prev: LeadState,
  formData: FormData,
): Promise<LeadState> {
  const ip = klientIp(await headers());

  // Alla försök per IP räknas före parsning och bildhantering så att en flod
  // inte kan bränna CPU. Best-effort per instans — se lib/spam.ts.
  if (forsokBegransat(ip)) {
    console.warn("Lead blockerad: för många försök från samma IP.");
    return { ok: false, fel: {}, meddelande: FEL_RATE };
  }

  // Honeypot: dolt fält som bara bots fyller i. Kvittera som "ok" utan att
  // skicka så att boten inte får veta att den blockerats.
  if (String(formData.get("webbplats") ?? "").trim()) return KVITTO;

  // Min-ifyllnadstid: misstänkt snabb submit = bot. Kvittera tyst som honeypot.
  if (forSnabb(formData.get("dt"))) return KVITTO;

  const tolkat = tolkaLead(formData);
  if (!tolkat.ok) {
    return tolkat.okandTyp
      ? { ok: false, fel: {}, meddelande: FEL_ALLMANT }
      : { ok: false, fel: tolkat.fel, meddelande: FEL_FALT };
  }
  const lead = tolkat.lead;

  // Giltiga inskick per IP räknas bara här, så att en kund som rättar fel inte
  // straffas av den snävare gränsen.
  if (inskickBegransat(ip)) {
    console.warn("Lead blockerad: för många inskick från samma IP.");
    return { ok: false, fel: {}, meddelande: FEL_RATE };
  }

  // Globalt mejltak per instans — skyddar Resend-kvoten mot distribuerad spam.
  // console.error: nås taket blockeras även riktiga kunder → ska synas i loggen.
  if (mejltakNatt()) {
    console.error("Lead blockerad: instansens mejltak är nått (möjlig spamvåg).");
    return { ok: false, fel: {}, meddelande: FEL_BELASTNING };
  }

  // Bilder (sälj/förmedling) → mejlbilagor. Best-effort: en misslyckad bild
  // eller hela processningen får aldrig fälla leaden.
  let bilagor: Bilaga[] = [];
  if (lead.typ === "salj" || lead.typ === "formedling") {
    try {
      const filer = formData
        .getAll("bilder")
        .filter((x): x is File => x instanceof File);
      bilagor = await processaBilder(filer);
    } catch (err) {
      console.error("Bildprocessning misslyckades:", err);
    }
  }

  try {
    await skickaLead(lead, bilagor);
  } catch (err) {
    console.error("Lead misslyckades:", err);
    return { ok: false, fel: {}, meddelande: FEL_ALLMANT };
  }

  return KVITTO;
}
