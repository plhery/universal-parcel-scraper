# Dylo Express

Dylo Express guides are tracked on its own tracker.

Dylo Express is a courier in Nuevo León that carries parcels, consolidated loads and full trucks
across Mexico with its own drivers. Its tracker shows the carrier and service beside a guide's
statuses, so some guides travel with partners.

## Numbers

The tracker's field shows `DYL-` and eight digits as its example. No public page shows a whole
guide, so there is no rule.

## How it works

The tracker is a single-page app whose script asks `GET /analytics-api/tracking/<guide>` on its own host,
without a session or CAPTCHA. The adapter asks the same and reads the guide's status, service and
destination and its scans: their date, time and description. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with `valid` false and the message "No se encontró información para esta guía" is a guide the
  tracker does not hold: not found.
- A guide without scans has no history yet.
- A reply for another guide, or `valid` false with another message, is inconclusive. HTTP 429 is a rate limit,
  and another HTTP answer, including a 404 without the tracker's message, an unavailable tracker.

## Notes

- The guide's `estatus` sets the current stage as the app's progress rail reads it; a status the app does not
  list leaves it to the scans, which carry no codes and are staged by the shared wording rules.
- The shared normalization drops hyphens, so the adapter writes a `DYL` guide with the hyphen the tracker's
  example shows. Another guide is sent as given, and the reply's guide is matched without hyphens.
- A scan's date and time come without an offset and are kept as a wall clock, as the app shows them.
- The app's estimated delivery is its own guess, the creation date plus five working days, so the adapter
  gives none. The service and the destination's town and state are read. The origin, the destination's name,
  the tags and the carrier stay out.
- No public guide is known, so the found reply is synthetic, in the layout the app's script reads, and no rule
  offers Dylo Express.

## Links

The tracker reads no guide from its address, so the catalog sends people to the tracking page.

## Testing

Set `DYLO_EXPRESS_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/dylo-express`. The not-found check asks an invented guide, or
`DYLO_EXPRESS_UNKNOWN_NUMBER` when set.
