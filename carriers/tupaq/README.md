# Tupaq Courier

Tupaq Courier parcels are tracked on its status page.

Tupaq Courier is a Dominican courier that receives purchases at an address in Miami and delivers
them in the Dominican Republic.

## Numbers

No public page shows a Tupaq number, so there is no rule. The adapter takes 6 to 40 letters, digits
and hyphens, with a digit.

## How it works

`direct` opens `app.iplus.com.do/tupaq/fe/lg-es/ut/Estatus.aspx?id=<number>`, the tenant's status
page on the iPlus courier platform, without a session, key or CAPTCHA. It reads the number the page
shows and its dated scans, newest first, with their places, through the reader it shares with
[Domex Expreso](../domex-do/README.md). `retry` asks once more when the request fails to reach the
page or hangs.

- The page's `Tracking inválido` notice in the form for the number is not found.
- A page for another number, such as Tupaq's own for a shop's number, is inconclusive, as is an empty
  form without a notice.
- A page with the number and no scans has no history. HTTP 429 is a rate limit; a redirect or
  another HTTP answer is an unavailable page.

## Notes

- The scans' clocks have no offset and span Miami and the Dominican Republic, so they are kept as
  local times.
- No Tupaq scan has been seen. The map stages the progress bar's milestones (`Tránsito`,
  `Disponible`, `Entregado`) and the shared wording rules the rest; the bar itself is not read, as it
  lags the scans.
- The found reply is synthetic: the tenant's page around the results block Domex Expreso's page
  shows.

## Links

The site opens `app.iplus.com.do/tupaq/fe/lg-es/ut/Estatus.aspx?id=<number>`, a page on the iPlus
courier platform, and the library reads the number from that address.

## Testing

Set `TUPAQ_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/tupaq`. The not-found check asks an invented number, or
`TUPAQ_UNKNOWN_NUMBER` when set.
