# Aeropaq

Aeropaq parcels are tracked on its status page.

Aeropaq is a Dominican courier that receives purchases abroad and delivers them through its
terminals across the Dominican Republic.

## Numbers

Its home page takes a tracking number, and its script treats a number with `WR02` as Aeropaq's own.
No public page shows an Aeropaq number, so there is no rule. The adapter takes 6 to 40 letters,
digits and hyphens, with a digit.

## How it works

`direct` opens `aeropaq-online.iplus.com.do/lg-es/ut/Estatus.aspx?id=<number>`, Aeropaq's status page
on the iPlus courier platform, without a session, key or CAPTCHA. It reads the number the page shows
and its dated scans, newest first, with their places, through the reader it shares with
[Domex Expreso](../domex-do/README.md). `retry` asks once more when the request fails to reach the
page or hangs.

- The page's `Tracking inválido` notice in the form for the number is not found.
- A page for another number, such as Aeropaq's own receipt for a shop's number, is inconclusive, as
  is an empty form without a notice.
- A page with the number and no scans has no history. HTTP 429 is a rate limit; a redirect or
  another HTTP answer is an unavailable page.

## Notes

- The home page's tracking box asks `aeropaq.com/wp-api/tracking/?code=<number>&type=iplus`, a JSON
  relay of the same iPlus scans, and USPS for other numbers. The adapter reads the iPlus page instead,
  which its tenants share and which answers an unknown number in the same way.
- The map stages the wordings the home page's script shows; billing and payment scans get no stage,
  and the shared wording rules stage the rest.
- The scans' clocks have no offset and span Miami and the Dominican Republic, so they are kept as
  local times.
- The found reply is synthetic: the tenant's page around the results block Domex Expreso's page
  shows, with those wordings.

## Links

The tracking box looks the number up from the home page, so there are no tracking links.

## Testing

Set `AEROPAQ_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/aeropaq`. The not-found check asks an invented number, or
`AEROPAQ_UNKNOWN_NUMBER` when set.
