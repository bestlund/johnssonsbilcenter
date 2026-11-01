import "server-only";

/**
 * Best-effort rate limiting i minnet, delad av lead-actionen och
 * CSP-rapportendpointen.
 *
 * OBS: Map:en lever i modulscope = per serverinstans. På Vercel är den inte
 * durabel över cold starts / horisontell skalning, så gränserna gäller per
 * instans. Uppgradera till en delad store (t.ex. Upstash Redis) eller en
 * Vercel Firewall-regel om missbruk blir ett verkligt problem.
 *
 * Minnet är begränsat: högst `maxNycklar` nycklar och högst `max` tidsstämplar
 * per nyckel, så en flod från många olika IP:n kan inte växa Map:en obegränsat.
 */

type Alternativ = {
  /** Glidande fönster i millisekunder. */
  fonsterMs: number;
  /** Max antal träffar per nyckel inom fönstret. */
  max: number;
  /** Tak för antal nycklar i minnet (äldst använda släpps först). */
  maxNycklar?: number;
};

/**
 * Skapar en begränsare. Den returnerade funktionen registrerar en träff för
 * nyckeln och returnerar `true` om nyckeln redan är över gränsen (träffen
 * räknas då inte).
 */
export function skapaBegransare({
  fonsterMs,
  max,
  maxNycklar = 5000,
}: Alternativ): (nyckel: string) => boolean {
  const traffar = new Map<string, number[]>();

  /** Släpper utgångna nycklar, sedan äldst använda tills det finns plats. */
  function stada(nu: number) {
    for (const [nyckel, lista] of traffar) {
      if (!lista.length || nu - lista[lista.length - 1] >= fonsterMs) {
        traffar.delete(nyckel);
      }
    }
    // Map:en behåller insättningsordning och vi flyttar använda nycklar sist
    // → den första nyckeln är den som använts längst tillbaka.
    while (traffar.size >= maxNycklar) {
      const aldst = traffar.keys().next().value;
      if (aldst === undefined) break;
      traffar.delete(aldst);
    }
  }

  return function begransad(nyckel: string): boolean {
    const nu = Date.now();
    const lista = (traffar.get(nyckel) ?? []).filter((t) => nu - t < fonsterMs);
    if (lista.length >= max) {
      traffar.set(nyckel, lista);
      return true;
    }
    if (!traffar.has(nyckel) && traffar.size >= maxNycklar) stada(nu);
    lista.push(nu);
    traffar.delete(nyckel);
    traffar.set(nyckel, lista);
    return false;
  };
}

/**
 * Klientens IP som rate-limit-nyckel. På Vercel skriver plattformen själv över
 * `x-forwarded-for`/`x-real-ip` (klientens egna värden släpps inte igenom), så
 * de går att lita på där. Utanför Vercel kan de förfalskas — då är detta bara
 * best-effort.
 *
 * IPv6 normaliseras till sitt /64-prefix: en enskild klient har normalt ett
 * helt /64-nät och skulle annars kunna rotera adress per request.
 */
export function klientIp(h: Headers): string {
  const ip = (
    h.get("x-forwarded-for")?.split(",")[0] ??
    h.get("x-real-ip") ??
    ""
  )
    .trim()
    .slice(0, 64);
  if (!ip) return "okand";
  return ip.includes(":") ? ipv6Prefix64(ip) : ip;
}

/** "2001:db8:a:b:1:2:3:4" / "2001:db8::1" → "2001:db8:a:b::/64" resp. "2001:db8:0:0::/64". */
function ipv6Prefix64(ip: string): string {
  const ren = ip.toLowerCase().split("%")[0];
  // IPv4-mappad adress (::ffff:1.2.3.4) → behandla som IPv4.
  const v4 = ren.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) return v4[1];

  let grupper: string[];
  if (ren.includes("::")) {
    const [vanster, hoger] = ren.split("::");
    const v = vanster ? vanster.split(":") : [];
    const h = hoger ? hoger.split(":") : [];
    const nollor = Math.max(0, 8 - v.length - h.length);
    grupper = [...v, ...Array<string>(nollor).fill("0"), ...h];
  } else {
    grupper = ren.split(":");
  }
  return (
    grupper
      .slice(0, 4)
      .map((g) => (parseInt(g, 16) || 0).toString(16))
      .join(":") + "::/64"
  );
}
