# Trablisa Exprés

Trablisa Exprés is the courier unit of the Trablisa group in Palma, Mallorca, with offices in Ibiza
and Menorca. It carries business document pouches and parcels across the Balearic Islands, and on to
mainland Spain and abroad.

## How it works

Its tracking page at `https://trablisa.factapp.es/IRIS/Seguimiento` is its tenant of IRIS, a courier
software that serves each courier on its own subdomain of `factapp.es`. It is read by the shared
reader in [Mundi Express's iris.ts](../mundi-express/iris.ts), described in [Mundi Express's
README](../mundi-express/README.md):

1. `direct`: `GET /IRIS/Seguimiento?s=<number>`, which runs the search on the server and answers
   HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A number the tenant does not hold gets the platform's alert, `Numero de Seguimiento Inexistente`,
and no table. A browser check, an alert with other words, another page, a redirect or a refused
request keeps its failure kind.

## Notes

- The page is bound to Trablisa Exprés by the name its cookie notice shows (`TRABLISA DISTRIBUCION Y
  SERVICIOS`) and to the whole number by the search form's value.
- Rows keep their wall clocks with no instant, as the page gives no zone. They are staged by the
  platform's codes, as on every courier of the platform.

## Limitations

- No Trablisa Exprés number is public. The found layout is read from a public reply of another
  courier on the platform, and the live check covers the request and the alert.
- The codes and details of Trablisa Exprés are not known; a row neither the platform's codes nor the
  shared rules stage leaves the stage to the newest row that has one.

## Numbers

No public page shows a Trablisa Exprés number, so there is no rule. The tests use a made-up number
and another courier's public number.

## Links

`/IRIS/Seguimiento?s=<number>` opens one shipment, so the catalog links each number there. Each IRIS
tenant keeps its own shipments, so links are read only on the company's tenant.

## Testing

`TRABLISA_EXPRES_TRACKING_NUMBER=… TRABLISA_EXPRES_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/trablisa-expres`
