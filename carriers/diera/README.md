# DIERA

DIERA parcels are tracked on its own tracker.

DIERA is a Polish forwarder in Warsaw with eleven branches, for parcels, part and full loads, and
road, sea, air and rail freight.

## Numbers

No public page shows a DIERA number, so there is no rule.

## How it works

The tracker's script asks `dot.diera.pl/api/parcel/tracking/info/<number>` with the token it sends for
every visitor, without a session or CAPTCHA. The reply has no dated scans: the adapter reads the parcel's
status and its planned unloading day, and returns them as a summary. A lookup that fails to reach the
tracker or hangs gets one more try.

- HTTP 400 with the reason "Nie odnaleziono paczki" is a number DIERA does not hold: not found. The page
  says "Nie można znaleźć paczki" for every failed lookup.
- HTTP 400 with "Invalid token" means the page has changed its token, and another reason is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.
- A reply without a status has no history yet.

## Notes

- The page draws a fixed list of steps as a progress bar and marks the current one. The status's words
  set the stage when the shared wording rules read them; otherwise the bar's last step reads as
  delivered and the other steps leave the stage unknown.
- The planned unloading day is the expected delivery while the parcel travels. A day in a layout the
  adapter does not know is reported in `unread_estimates`.
- The unloading town is the recipient's address. The loading town, its planned day, the address for
  notices and the notice options are left out.
- The reply does not repeat the number, so it cannot be checked against it.
- No public number is known, so the found reply is synthetic, in the layout the page's script reads,
  and no rule offers DIERA.

## Links

`tracking.diera.pl/?usn=<number>` only fills in the form, so the catalog sends people to the
tracking page.

## Testing

Set `DIERA_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/diera`. The not-found check asks an invented number, or
`DIERA_UNKNOWN_NUMBER` when set.
