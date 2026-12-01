# Mensajería Las Rozas

Mensajería Las Rozas is a courier of Las Rozas de Madrid. Its tracker spells it `Mensajeria las
Rosas`. Its own waybills are on its IRIS tracker.

## How it works

Its tracking page at `https://express360.factapp.es/IRIS/Seguimiento` is its tenant of IRIS, a
courier software that serves each courier on its own subdomain of `factapp.es`. The shared IRIS
tracker in [Mundi Express's iris.ts](../mundi-express/iris.ts), described in [Mundi Express's
README](../mundi-express/README.md), reads it with this tenant's host and name:

1. `direct`: `GET /IRIS/Seguimiento?s=<number>`, which runs the search on the server and answers
   HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A number the tenant does not hold gets the platform's alert, `Numero de Seguimiento Inexistente`,
and no table. Recognition asks the same lookup. A browser check, an alert with other words, another
page, a redirect or a refused request keeps its failure kind.

## Notes

- The page is bound to Mensajería Las Rozas by the name its cookie notice shows (`Mensajeria las
  Rosas`) and to the whole number by the search form's value.
- Rows keep their wall clocks with no instant, as the page gives no zone. They are staged by the
  platform's codes, as on every courier of the platform.

## Limitations

- No Mensajería Las Rozas number is public. The found layout is read from a public reply of another
  courier on the platform, and the live check covers the request and the alert.
- The codes and details of Mensajería Las Rozas are not known; a row neither the platform's codes
  nor the shared rules stage leaves the stage to the newest row that has one.

## Numbers

No public page shows a Mensajería Las Rozas number, so there is no rule. Detection never offers the
carrier: parcels reach it by an explicit carrier or a link to its tracker.

## Links

`/IRIS/Seguimiento?s=<number>` opens one shipment, so the catalog links each number there. Each IRIS
tenant keeps its own shipments, so links are read only on the company's tenant.

## Testing

Set `MENSAJERIA_LAS_ROZAS_TRACKING_NUMBER` (and `MENSAJERIA_LAS_ROZAS_UNKNOWN_NUMBER` for the
not-found answer) outside the repository and run `npm run test:carriers:live --
carriers/mensajeria-las-rozas`.
