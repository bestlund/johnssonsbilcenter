import SiteHeader from "@/app/components/SiteHeader";
import SiteFooter from "@/app/components/SiteFooter";
import SaljFormular from "@/app/components/SaljFormular";
import { MAXLANGD } from "@/lib/leadvalidering";

export const metadata = {
  title: "Sälj din bil i Helsingborg — kostnadsfri värdering",
  alternates: { canonical: "/salj-din-bil" },
  description:
    "Sälj din bil till Johnsson Bilcenter i Helsingborg. Rättvist bud och kostnadsfri värdering, oftast samma dag. Fyll i registreringsnummer så återkommer vi.",
};

/**
 * Första värdet av en query-param, längdbegränsat. Upprepade parametrar
 * (`?reg=a&reg=b`) kommer som array — utan detta kraschade sidan.
 */
function param(v: string | string[] | undefined, max: number): string {
  return (Array.isArray(v) ? v[0] : v)?.slice(0, max) ?? "";
}

/**
 * Sälj din bil till oss. Hero-flikens reg.nr-fält skickar hit (?reg=&pris=&tel=)
 * och förifyller formuläret. Leads går som strukturerat mejl (M2).
 */
export default async function SaljDinBil({
  searchParams,
}: PageProps<"/salj-din-bil">) {
  const sp = await searchParams;

  return (
    <>
      <SiteHeader />
      <main className="shell flex-1 pt-16 pb-20 lg:pt-24 lg:pb-28">
        <div className="max-w-2xl">
          <h1>Sälj din bil till Johnsson Bilcenter</h1>
          <p className="body-lg mt-5 text-mist">
            Vi köper och förmedlar begagnade bilar. Rättvist bud och kostnadsfri
            värdering, oftast samma dag. Vill du hellre att vi säljer bilen åt dig
            mot att du kan få mer betalt? Läs om vår{" "}
            <a href="/formedling" className="link">
              bilförmedling
            </a>
            .
          </p>

          <SaljFormular
            start={{
              regnr: param(sp.reg, MAXLANGD.regnr),
              pris: param(sp.pris, MAXLANGD.tal),
              telefon: param(sp.tel, MAXLANGD.telefon),
            }}
          />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
