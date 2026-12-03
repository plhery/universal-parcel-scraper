# Crosswin

Crosswin parcels are tracked on its own tracker.

Crosswin, formerly Romania Express, is a cross-border e-commerce consolidator in Tychy, Poland. It
carries parcels to Romania, Hungary, Bulgaria and other countries of central and south-eastern
Europe and hands them to local carriers and eMAG easybox lockers there. Its site is crosswin.pl.

## Numbers

No public page shows a Crosswin number or its layout, so there is no rule.

## How it works

The tracking page asks `api.crosswin.app/app/v2/public/shipment/<number>/history` without a session
or CAPTCHA. The adapter does the same and reads the shipment's parcels: the asked parcel when the
number is one parcel's waybill, else the first, which the page opens on. It keeps each status's time,
place and Polish name, or the Romanian name when there is no Polish one. A lookup that fails to
reach the tracker or hangs gets one more try.

- HTTP 404 with the message "Ta przesyłka nie istnieje!" is a number the tracker does not hold: not
  found. The page words it "Nie znaleziono przesyłki o podanym numerze".
- A shipment without parcels, or a parcel without statuses, has no history yet. The page words it
  "Această expediere nu are încă istoric".
- Cloudflare's browser check is a challenge. HTTP 429 is a rate limit; another HTTP answer, a 404
  without that message or a web page in place of JSON is an unavailable tracker.

## Notes

- Status names are free text Crosswin's staff keep in Polish and Romanian, without codes. The shared
  wording rules stage them, and a plain delivery in either language reads as delivered unless it
  names a locker, a pickup point, the sender, a failure or a delivery still to come.
- Statuses marked hidden, which the page keeps from customers, are left out, as are the staff names
  and workstations the reply carries.
- A status time without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Crosswin.

## Links

The tracking page opens a number from its path, as in `/tracking/`.

## Testing

Set `CROSSWIN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/crosswin`. The not-found check asks an invented number, or
`CROSSWIN_UNKNOWN_NUMBER` when set.
