# Sumicolcarga

Sumicolcarga, registered as Empresa de Transporte Suministros Colcarga, carries goods and parcels
across Colombia from Bogotá. The Sigue tu envío button of its site, sumicolcarga.com, links its
tracker.

## How it works

Its tracker is its host on Gelotra, a transport management system that gives each firm its own host.
The shared reader in [Redecarga's gelotra.ts](../redecarga/gelotra.ts) reads it:

1. `direct`: `GET https://sumicarga.gelotra.com/rastrearguia?guia=<guide>`, a server-rendered page
   in Spanish, without a session.

The page is kept only when its search form repeats the guide asked and its logo is the firm's, and
every document link names that guide. The logo's alternative text is the firm's registered name. A
guide the host holds nothing for gets the platform's sentence "No se encontraron resultados", read
as not found. The platform shows another firm's page for a host it does not know, so another logo, a page
without the form or a browser check is a failure, never not found.

## Notes

- Scan clocks are Bogotá wall clocks, kept to the minute or the second as the page gives them. The
  office or logistics centre after a scan becomes its location; the leg's destination after a
  departure stays in the wording.
- Wordings are staged by the platform's map in [Redecarga's status.ts](../redecarga/status.ts): the
  check-in at the origin office and the delivery. Other wordings carry no stage until a guide of
  this firm shows them.

## Limitations

- No guide from Sumicolcarga is public. The found layout is read from Redecarga's, and the live
  check covers the request and the not-found answer.
- The delivery summary, the documents and the event icons are not read.

## Numbers

No public page shows a guide from Sumicolcarga, so there is no rule. The adapter takes the whole
guide, prefix included: up to 32 letters and digits with at least one digit. Detection never offers
the carrier: parcels reach it by an explicit carrier.

## Testing

`npm run test:carriers:live -- carriers/sumicolcarga` asks for an invented guide and expects not
found. `SUMICOLCARGA_TRACKING_NUMBER` set outside the repository also reads a guide's timeline, and
`SUMICOLCARGA_UNKNOWN_NUMBER` replaces the invented guide.
