import "server-only";
import { cache } from "react";
import { z } from "zod";

/**
 * Google Places API (New) — hämtar företagets betyg + recensioner SERVER-SIDE.
 *
 * Nyckeln (GOOGLE_PLACES_API_KEY) läses bara här, på servern — den når aldrig
 * webbläsaren (inget NEXT_PUBLIC_-prefix, och `server-only` fäller bygget om
 * modulen importeras från klientkod). "Alla nycklar dolda."
 *
 * Begränsningar (Googles API, inte vår kod):
 *  - Max 5 recensioner returneras, Google väljer vilka. Aggregatet (betyg/antal)
 *    är däremot komplett.
 *  - `reviews` är Googles dyraste fält-tier → vi cachar 1 gång/dygn (revalidate),
 *    så det blir ~1 anrop/dygn oavsett trafik.
 *  - Attribuering krävs: visa författarnamn + foto och länka till Google, ändra
 *    inte texten. Det gör badge-komponenten.
 *
 * Svaret är extern data → valideras med zod innan det når sidan: rimliga betyg,
 * längdbegränsad text, avatarer bara från Googles bild-CDN och länkar bara till
 * Google över https (de hamnar i src/href).
 *
 * Vid fel/utan nyckel returneras RESERV (kända riktiga siffror, tomma citat) så
 * att heron alltid renderar.
 */

const PLACE_ID_RESERV = "ChIJT3F6RsslUkYRQ9aWTcPTrB0";
// Place ID:t hamnar i URL-pathen → env-värdet används bara om det ser ut som ett
// Google-ID (base64url-tecken), annars den kända konstanten.
const PLACE_ID_ENV = process.env.GOOGLE_PLACES_ID ?? "";
const PLACE_ID = /^[A-Za-z0-9_-]{10,256}$/.test(PLACE_ID_ENV)
  ? PLACE_ID_ENV
  : PLACE_ID_RESERV;
const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

/** Exakt de fält vi visar — FieldMask styr också vad Google debiterar. */
const FALTMASK = "rating,userRatingCount,googleMapsUri,reviews";
const TIMEOUT_MS = 5000;

const MAX_RECENSIONER = 5;
const MAX_TEXT = 2000;
const MAX_NAMN = 100;
const MAX_NAR = 60;

const GOOGLE_VARDAR = new Set(["google.com", "www.google.com", "maps.google.com"]);
const AVATAR_VARDAR = new Set(["lh3.googleusercontent.com"]);

// Kanonisk länk till alla omdömen på Google (samma som omdömessektionen).
const ALLA_OMDOMEN_LANK =
  "https://www.google.com/search?q=Johnsson+Bilcenter+AB&si=APenkKm7iecQ4G6P-TsbSMFKIQtv3EFIqRAFw-i8uEbk55Z-_11SUEp8b3UmJ2sLe5p3rRKlVGo433jCuR7mzMgyS5ZKWbxCTw2Wtey4q63o4c9tyFxXfL0%3D";

export type GoogleRecension = {
  forfattare: string;
  avatarUrl: string | null;
  betyg: number;
  text: string;
  nar: string;
  lank: string;
};

export type GoogleOmdomen = {
  betyg: number; // 4.9
  antal: number; // 61
  lank: string; // till alla omdömen
  recensioner: GoogleRecension[];
};

// Kända riktiga aggregatsiffror (verifierade mot API 2026-07) som fallback.
const RESERV: GoogleOmdomen = {
  betyg: 4.9,
  antal: 61,
  lank: ALLA_OMDOMEN_LANK,
  recensioner: [],
};

const PlacesText = z.object({ text: z.string().optional() }).optional();

const PlacesRecension = z.object({
  rating: z.number().min(1).max(5).optional(),
  relativePublishTimeDescription: z.string().optional(),
  text: PlacesText,
  originalText: PlacesText,
  authorAttribution: z
    .object({
      displayName: z.string().optional(),
      photoUri: z.string().optional(),
    })
    .optional(),
  googleMapsUri: z.string().optional(),
});

const PlacesSvar = z.object({
  rating: z.number().min(1).max(5).optional(),
  userRatingCount: z.number().int().nonnegative().optional(),
  googleMapsUri: z.string().optional(),
  // Valideras per recension (efter kapning till MAX_RECENSIONER) nedan, så en
  // trasig recension inte fäller resten.
  reviews: z.unknown().optional(),
});

/** https-URL på en tillåten värd (utan inloggningsuppgifter), annars null. */
function sakerUrl(v: string | undefined, vardar: Set<string>): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    const ok =
      u.protocol === "https:" &&
      vardar.has(u.hostname) &&
      !u.username &&
      !u.password;
    return ok ? u.href : null;
  } catch {
    return null;
  }
}

const kort = (s: string | undefined, max: number) => (s ?? "").slice(0, max);

/** Validerar Places-svaret → vår form. null om aggregatdelen är ogiltig. */
function tolkaPlacesSvar(json: unknown): GoogleOmdomen | null {
  const d = PlacesSvar.safeParse(json);
  if (!d.success) return null;

  const platsLank = sakerUrl(d.data.googleMapsUri, GOOGLE_VARDAR);
  const ravara = Array.isArray(d.data.reviews)
    ? d.data.reviews.slice(0, MAX_RECENSIONER)
    : [];
  const recensioner: GoogleRecension[] = ravara.flatMap((ra) => {
    const p = PlacesRecension.safeParse(ra);
    if (!p.success) return [];
    const r = p.data;
    return [
      {
        forfattare:
          kort(r.authorAttribution?.displayName, MAX_NAMN) || "Google-användare",
        avatarUrl: sakerUrl(r.authorAttribution?.photoUri, AVATAR_VARDAR),
        betyg: r.rating ?? 5,
        // Svenska originalet i första hand (sajten är svensk).
        text: kort(r.originalText?.text ?? r.text?.text, MAX_TEXT),
        nar: kort(r.relativePublishTimeDescription, MAX_NAR),
        lank:
          sakerUrl(r.googleMapsUri, GOOGLE_VARDAR) ??
          platsLank ??
          ALLA_OMDOMEN_LANK,
      },
    ];
  });

  return {
    betyg: d.data.rating ?? RESERV.betyg,
    antal: d.data.userRatingCount ?? RESERV.antal,
    lank: ALLA_OMDOMEN_LANK,
    recensioner,
  };
}

/**
 * React `cache` = ett anrop per rendering trots att sidan, heron och
 * omdömessektionen alla frågar. (Nexts egen fetch-deduplicering hoppar över
 * anrop med `signal`, som timeouten kräver.)
 */
export const hamtaGoogleOmdomen = cache(async (): Promise<GoogleOmdomen> => {
  if (!API_KEY) return RESERV;
  try {
    const url = new URL(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(PLACE_ID)}`,
    );
    url.searchParams.set("languageCode", "sv");
    const res = await fetch(url.href, {
      headers: {
        "X-Goog-Api-Key": API_KEY,
        "X-Goog-FieldMask": FALTMASK,
      },
      // 1 gång/dygn — håller kostnad nere och betyget färskt. Next cachar bara
      // svar med status 200, så ett fel fastnar inte i cachen ett dygn.
      next: { revalidate: 86400, tags: ["google-omdomen"] },
      // Ett hängande Google får inte hålla uppe renderingen.
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return RESERV;
    return tolkaPlacesSvar(await res.json()) ?? RESERV;
  } catch {
    return RESERV;
  }
});
