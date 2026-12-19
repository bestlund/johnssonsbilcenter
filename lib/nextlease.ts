/**
 * Nextlease API-klient.
 *
 * Endpointen upptäcktes i widgetens klientbundle (embedded.nextlease.se).
 * Den är odokumenterad men publik — samma anrop som widgeten själv gör.
 * Om Nextlease ändrar den slutar den här sektionen fungera; se felhanteringen
 * i BilarILager-komponenten.
 */

const API_BAS = "https://api.nextlease.se/api/v1";
const BILD_BAS = "https://dattd4s4rdse4.cloudfront.net/Vehicles";

/** Enda verifierade bildstorlekarna är 320x210 och 900x600. */
export const bildUrl = (id: string, storlek: "320x210" | "900x600" = "900x600") =>
  `${BILD_BAS}/${storlek}/${id}`;

export type Fordon = {
  uid: string;
  brand: string;
  model: string;
  modelDescription: string;
  modelYear: number;
  mileage: number;
  price: number;
  monthlyPrice: number;
  fuelType: string;
  gearBoxType: string;
  bodyType: string;
  registrationNumber: string;
  vehicleImage: string | null;
  vehicleImages: string[];
};

type Svar = {
  totalCount: number;
  items: Fordon[];
};

/**
 * Nextleases ID:n (dealer och fordon) är UUID:n — verifierat mot export-API:t
 * (2026-11). ID:n från URL/env hamnar i API-anrop, canonical och iframens
 * hash, så allt annat avvisas. Byter Nextlease format: justera här.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const arNextleaseUid = (v: string) => UUID.test(v);

// Egen publiceringskonfig för nya sajten (skild från Framer-sajtens UID), så att
// Simons stilinställningar för utvecklingssajten inte påverkar live-sajten.
const DEALER_UID_ENV = process.env.NEXT_PUBLIC_NEXTLEASE_UID ?? "";
export const DEALER_UID = arNextleaseUid(DEALER_UID_ENV)
  ? DEALER_UID_ENV
  : "1fb18af2-7317-4074-811d-e3eef824a073";

type HamtResultat = { fordon: Fordon[]; totalt: number };

/**
 * Internt: hämtar HELA lagret (pageSize=50) cachat en timme. Delas av alla
 * publika funktioner nedan så att bara ett API-anrop görs per rendering.
 * Returnerar tom lista vid fel så att sidan ändå renderar (sektionen döljs).
 */
async function hamtaAlla(): Promise<HamtResultat> {
  try {
    const res = await fetch(
      `${API_BAS}/export-vehicles/${DEALER_UID}?pageSize=50`,
      { next: { revalidate: 3600 } },
    );
    if (!res.ok) return { fordon: [], totalt: 0 };
    const data: Svar = await res.json();
    return { fordon: data.items ?? [], totalt: data.totalCount ?? 0 };
  } catch {
    return { fordon: [], totalt: 0 };
  }
}

/** Hela lagret — för browse (/bilar) och hero-typeahead som filtrerar på klientsidan. */
export async function hamtaAllaFordon(): Promise<HamtResultat> {
  return hamtaAlla();
}

/** En bil ur lagret — för delningsmetadata på /objekt/[uid]. null om såld/okänd/ogiltig. */
export async function hamtaFordon(uid: string): Promise<Fordon | null> {
  if (!arNextleaseUid(uid)) return null;
  const { fordon } = await hamtaAlla();
  return fordon.find((f) => f.uid === uid) ?? null;
}

/** 15958 → "15 958 mil" osv. Svensk tusenavgränsare. */
export const formatTal = (n: number) => n.toLocaleString("sv-SE");
