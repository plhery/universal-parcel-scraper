# TransGo

TransGo guides are tracked on its own tracker.

Trans Go Bajío, S.A. de C.V., of León, Guanajuato, distributes goods across Mexico: parcels, part
and full loads, critical shipments and storage.

## Numbers

No public page shows a TransGo guide, so there is no rule.

## How it works

The home page's tracking form asks `GET api.transgo.mx/tracking/<guide>` with the key its script gives every
visitor, without a session or CAPTCHA. The adapter asks the same and reads the guide's movements: their dates,
wording and status codes. A lookup that fails to reach the tracker or hangs gets one more try.

- No movements, with the summary "Records not found for provided tracking number", is a guide the tracker does
  not hold: not found. The page words it as no record of the number.
- Movements without wording leave the guide with no history.
- No movements without that summary is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- The shared wording rules stage a movement first; the codes the page's progress rail draws stage the rest. The
  page reads `RUT02` as "en ruta" without saying whether it is the delivery round, so it stays in transit unless
  its wording says more.
- A date without an offset is kept as a wall clock, as the page shows it.
- The reply does not repeat the guide, so it cannot be checked against the one asked for.
- The summary gives the destination's town and, for a delivered guide, who took it and who delivered it, which the
  page shows: they are the recipient's address, the signer and the courier. The origin is not read.
- No public guide is known, so the found reply is synthetic, in the layout the home page's script reads, and no
  rule offers TransGo.

## Links

The form reads no guide from the page's address, so the catalog sends people to the home page.

## Testing

Set `TRANSGO_MX_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/transgo-mx`. The not-found check asks an invented guide, or
`TRANSGO_MX_UNKNOWN_NUMBER` when set.
