# Estelar Express

Estelar Express carries goods and parcels from Bogotá to more than 250 destinations in Colombia. The
Rastrea button of its site, estelarexpress.co, opens its tracker.

## How it works

Its tracker is its host on Gelotra, a transport management system that gives each firm its own host.
The shared reader in [Redecarga's gelotra.ts](../redecarga/gelotra.ts) reads it:

1. `direct`: `GET https://estelarexpress.gelotra.com/rastrearguia?guia=<guide>`, a server-rendered
   page in Spanish, without a session.

The page is kept only when its search form repeats the guide asked and its logo is the firm's, and
every document link names that guide. A guide the host holds nothing for gets the platform's
sentence "No se encontraron resultados", read as not found. The platform shows another firm's page
for a host it does not know, so another logo, a page without the form or a browser check is a
failure, never not found.

## Notes

- Scan clocks are Bogotá wall clocks, kept to the minute or the second as the page gives them. The
  office or logistics centre after a scan becomes its location; the leg's destination after a
  departure stays in the wording.
- Wordings are staged by the firm's own entries in `statuses.json`, then by the platform's in
  [Redecarga's status.ts](../redecarga/status.ts). The page gives the delivery the clock of its
  `Recibido en destino` scan.

## Limitations

- The delivery summary, the documents and the event icons are not read.

## Numbers

Guides on tracker pages a search engine indexes start with EE and seven digits or REM and six. The
firm publishes no format, so there is no rule. The adapter takes the whole guide, prefix included:
up to 32 letters and digits with at least one digit. Detection never offers the carrier: parcels
reach it by an explicit carrier.

## Testing

`npm run test:carriers:live -- carriers/estelar-express` asks for an invented guide and expects not
found. `ESTELAR_EXPRESS_TRACKING_NUMBER` set outside the repository also reads a guide's timeline,
and `ESTELAR_EXPRESS_UNKNOWN_NUMBER` replaces the invented guide.
