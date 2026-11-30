# Kilbourne

Kilbourne is a courier in Las Rozas de Madrid for same-day collections and deliveries in the
Comunidad de Madrid, with e-commerce storage, picking and packing. Its national parcels go through
[GLS](../gls-es/README.md).

## How it works

Its tracking page at `https://kilbourne.factapp.es/IRIS/Seguimiento` is its tenant of IRIS, a
courier software that serves each courier on its own subdomain of `factapp.es`. It is read by the
shared reader in [Mundi Express's iris.ts](../mundi-express/iris.ts), described in [Mundi Express's
README](../mundi-express/README.md):

1. `direct`: `GET /IRIS/Seguimiento?s=<number>`, which runs the search on the server and answers
   HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A number the tenant does not hold gets the platform's alert, `Numero de Seguimiento Inexistente`,
and no table. A browser check, an alert with other words, another page, a redirect or a refused
request keeps its failure kind.

## Notes

- The page is bound to Kilbourne by the name its cookie notice shows (`KILBOURNE CORPORATE S.L.`)
  and to the whole number by the search form's value.
- Rows keep their wall clocks with no instant, as the page gives no zone. They are staged by the
  platform's codes, as on every courier of the platform.

## Limitations

- No Kilbourne number is public. The found layout is read from a public reply of another courier on
  the platform, and the live check covers the request and the alert.
- The codes and details of Kilbourne are not known; a row neither the platform's codes nor the
  shared rules stage leaves the stage to the newest row that has one.

## Numbers

No public page shows a Kilbourne number, so there is no rule. The tests use a made-up number and
another courier's public number.

## Links

`/IRIS/Seguimiento?s=<number>` opens one shipment, so the catalog links each number there. Each IRIS
tenant keeps its own shipments, so links are read only on the company's tenant.

## Testing

`KILBOURNE_TRACKING_NUMBER=… KILBOURNE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/kilbourne`
