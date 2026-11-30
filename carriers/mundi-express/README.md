# Mundi Express

Mundi Express is a Zaragoza courier for urban deliveries and dedicated direct runs, with its own
couriers. It belongs to the [GLS](../gls-es/README.md) network, and its national parcels are
tracked at GLS.

## How it works

Its tracking page is its tenant of IRIS, a courier software that serves each courier on its own
subdomain of `factapp.es`; Mundi Express's is named after the city (`zaragoza.factapp.es`). The
shared reader in [iris.ts](iris.ts) reads it for every courier in the catalogue on the platform:

1. `direct`: `GET /IRIS/Seguimiento?s=<number>`, the address the courier's tracking links use,
   which runs the search on the server and answers HTML without a session, key, CAPTCHA or
   browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Every reply repeats the search form with the number. A found shipment adds a table of its statuses.
A number the tenant does not hold gets the platform's alert, `Numero de Seguimiento Inexistente`,
and no table. A browser check, an alert with other words, another page, a redirect or a refused
request keeps its failure kind.

## Notes

- The subdomain alone selects the courier: each tenant keeps its own shipments, and another
  tenant's number gets the alert. The page is bound to the courier by the name its cookie notice
  shows (`Mundi Express Aragón`) and to the whole number by the search form's value. The search
  matches the whole number only.
- The table lists a row per status, oldest first: a day and clock, the platform's status code and
  the courier's detail, which can be empty. Rows keep their wall clocks with no instant, as the page
  gives no zone. A row listed twice is read once.
- Rows are staged by the platform's codes seen in a public reply, then by the shared wording rules
  on the detail; see [status.ts](status.ts). Processing a shipment and passing it to a partner's
  platform are records that move nothing and keep the stage of the scan before them.
- A row's detail can name a partner network the shipment was passed to and its number there; the
  library keeps the wording and does not follow the partner's number.

## Limitations

- No Mundi Express number is public. The found layout is read from a public reply of another courier
  on the platform, and the live check of Mundi Express's tenant covers the request and the alert.
- Only the codes of that reply are mapped; Mundi Express's own codes and details are not known.

## Numbers

No public page shows a Mundi Express number, so there is no rule. The tests use a made-up number and
another courier's public number.

## Links

The company's site links the tracker over HTTP; the catalog uses its HTTPS address.
`/IRIS/Seguimiento?s=<number>` opens one shipment, so the catalog links each number there. Each IRIS
tenant keeps its own shipments, so links are read only on the company's tenant.

## Testing

`MUNDI_EXPRESS_TRACKING_NUMBER=… MUNDI_EXPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/mundi-express`
