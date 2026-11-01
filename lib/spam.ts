import "server-only";
import { skapaBegransare } from "./ratelimit";

/**
 * Best-effort spam-skydd för lead-formulären (M2), utöver honeypot:
 *  1. Min-ifyllnadstid — bots skickar direkt; människor tar sekunder.
 *  2. Rate limits per serverinstans (se lib/ratelimit.ts för begränsningarna):
 *     a) alla försök per IP — räknas FÖRE parsning och bildhantering, så att en
 *        flod inte kan bränna CPU. Generöst, så en kund som rättar fel klarar sig.
 *     b) giltiga inskick per IP — samma gräns som tidigare (5 / 10 min) plus
 *        ett dygnstak, så att en enda IP inte ensam kan fylla c) och låsa ute
 *        alla andra (5 / 10 min räcker annars till 30 / timme).
 *     c) globalt mejltak — skyddar Resend-kvoten och inkorgen mot distribuerad
 *        spam (många IP:n som var för sig håller sig under b).
 */

const MIN_IFYLLNAD_MS = 1500;
const TIO_MIN = 10 * 60 * 1000;
const EN_TIMME = 60 * 60 * 1000;
const ETT_DYGN = 24 * EN_TIMME;

const forsok = skapaBegransare({ fonsterMs: TIO_MIN, max: 20 });
const inskick = skapaBegransare({ fonsterMs: TIO_MIN, max: 5 });
const inskickDygn = skapaBegransare({ fonsterMs: ETT_DYGN, max: 10 });
const mejl = skapaBegransare({ fonsterMs: EN_TIMME, max: 60, maxNycklar: 1 });

/**
 * Sant om formuläret fylldes i misstänkt snabbt. Endast när klienten satte `dt`
 * (JS på) — saknas det hoppar vi kontrollen så no-JS-submits (progressive
 * enhancement) inte blockeras.
 */
export function forSnabb(dt: FormDataEntryValue | null): boolean {
  if (dt == null || dt === "") return false;
  const n = Number(dt);
  return Number.isFinite(n) && n < MIN_IFYLLNAD_MS;
}

/** (a) Registrerar ett försök och returnerar true om IP:t är över gränsen. */
export function forsokBegransat(ip: string): boolean {
  return forsok(ip);
}

/** (b) Registrerar en giltig inskickning och returnerar true om IP:t är över någon av gränserna. */
export function inskickBegransat(ip: string): boolean {
  return inskick(ip) || inskickDygn(ip);
}

/** (c) Registrerar ett mejl och returnerar true om instansens tak är nått. */
export function mejltakNatt(): boolean {
  return mejl("alla");
}
