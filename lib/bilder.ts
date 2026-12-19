import "server-only";
import type { Bilaga } from "./leads";

const MAX_ANTAL = 6;
// Vercel kapar en Server Action-request vid 4,5 MB och klienten budgeterar
// 4 MB totalt (se Bildvaljare). Gränserna här är försvar på djupet ifall
// bodySizeLimit höjs.
const MAX_BYTES_PER_FIL = 4.5 * 1024 * 1024;
const MAX_BYTES_TOTALT = 4.5 * 1024 * 1024;

type Bildtyp = "jpg" | "png" | "webp";

const PNG_SIGNATUR = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Bildtyp utifrån filens första bytes (magic bytes). Klientens MIME-typ och
 * filnamn går inte att lita på — en SVG eller HTML-fil kan skickas som
 * `image/jpeg`. Allt annat än JPEG/PNG/WebP ger null.
 */
function bildtyp(b: Buffer): Bildtyp | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return "jpg";
  }
  if (b.length >= 8 && PNG_SIGNATUR.every((x, i) => b[i] === x)) return "png";
  if (
    b.length >= 12 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

/**
 * Gör uppladdade bilder till mejlbilagor (server-only).
 *
 * Bilderna är redan färdigbehandlade klient-side (se `komprimera` i
 * Bildvaljare): storleksändrade till max 1400px, JPEG-komprimerade och
 * EXIF/GPS-strippade genom canvas-re-encode. Här verifierar vi bara att det
 * faktiskt är bilder (magic bytes), och base64-kodar dem för bilagan med
 * filändelse efter den verkliga typen.
 *
 * Ingen server-bildbehandling (sharp) — det gav ett native-beroende (libvips)
 * som inte gick att ladda på Vercels Linux-runtime och kraschade hela
 * lead-actionen. Next behåller sin egen sharp för bildoptimering; det här är
 * fristående.
 *
 * Ogiltiga/oläsbara filer hoppas tyst så att en trasig bild aldrig fäller leaden.
 */
export async function processaBilder(filer: File[]): Promise<Bilaga[]> {
  const bilagor: Bilaga[] = [];
  let totalt = 0;
  let hoppade = 0;

  for (const fil of filer.slice(0, MAX_ANTAL)) {
    if (
      !fil ||
      fil.size === 0 ||
      fil.size > MAX_BYTES_PER_FIL ||
      totalt + fil.size > MAX_BYTES_TOTALT
    ) {
      hoppade++;
      continue;
    }
    try {
      const buf = Buffer.from(await fil.arrayBuffer());
      const typ = bildtyp(buf);
      if (!typ) {
        hoppade++;
        continue;
      }
      totalt += buf.length;
      bilagor.push({
        filename: `bil-${bilagor.length + 1}.${typ}`,
        content: buf.toString("base64"),
      });
    } catch {
      hoppade++; /* oläsbar → hoppa tyst */
    }
  }

  if (hoppade) {
    console.warn(`Bilagor: ${hoppade} fil(er) hoppades över (typ/storlek).`);
  }
  return bilagor;
}
