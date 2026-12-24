# Perú Box Air

Perú Box Air parcels are tracked on its tracking software's service.

Perú Box Air SAC, in Callao, is an international courier and customs agent with its own customs
code. It brings online purchases from the United States to buyers' doors in Peru and handles cargo
and customs clearance. Its site is peruboxair.pe.

## Numbers

Its tracker takes an air or sea guide number and gives no layout; its example guide is two letters, a
hyphen and digits. No public number is known, so there is no rule; the adapter takes 4 to 30 letters,
digits and hyphens with a digit, as the tracking page does.

## How it works

Powersys, the Lima software firm behind Perú Box Air's tracking, serves an open JSON service without a
login or CAPTCHA. Its tracking widget asks `GET https://api.powersys.com.pe/api/v1/tracking/{site}/{number}`,
the site being the courier's host, `www.peruboxair.pe`; the adapter asks it the same way. The reply lists the
guide's summary, then its scans with their time, motive wording, motive code and progress step. The service is
slow to answer a guide it does not hold, so a lookup gets a minute; one that fails to reach the service or hangs
gets one more try.

- The summary GUIA NO ENCONTRADA with the undated row TRACKING NO ENCONTRADO, or an empty list, is not found.
- A summary without a dated scan has no history yet.
- HTTP 429 is a rate limit: the service allows sixty requests every fifteen minutes and says when its window
  resets. A 404 is a site the service no longer serves ("Cliente no encontrado o inactivo.") or a moved route,
  and it, a redirect, a refusal or another status is an unavailable service, never a missing guide.

## Notes

- A scan's stage comes from its motive code where the tracking page's script names it (12 the green customs
  channel, 15 the delivery), then from the customs wording the script groups under its customs step, then from
  the shared wording rules, then from the widget's progress step (`ordmot`, 1 to 6: warehouse to delivery).
- The widget shows a scan's time without a zone, so it is kept as a wall clock.
- The reply echoes no field known to hold the guide number, so it is not bound to the number asked.
- A delivery's observation, "ENTREGADO A" and a name, is read for who took the parcel. The other
  observations, the summary's pieces, contents and references, its weight, which has no unit, and each scan's
  user and document are not read.
- The current tracking page asks its own `/api/tracking.php?guia={number}`, which answers an unknown guide with
  HTTP 404; the adapter asks Powersys's service, whose replies the widget's script documents.
- No public number is known, so the found reply is synthetic, in the layout of the real not-found reply and the
  widget's fields, and no rule offers Perú Box Air.

## Links

The tracking page looks up a guide given in its query as `guia`.

## Testing

Set `PERU_BOX_AIR_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/peru-box-air`. The not-found check asks an invented guide, or
`PERU_BOX_AIR_UNKNOWN_NUMBER` when set.
