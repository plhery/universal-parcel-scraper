# 99minutos

Tracks 99minutos parcels in Mexico, Chile, Peru, Colombia and Argentina through 99minutos's own
tracker.

## How it works

One POST of the search form, `intent=search` and `guides={number}`, to
`tracking.99minutos.com/search/{number}.data`, the data address of the page the form opens. It
names the site as its `Origin` and needs no account, cookie, key, CAPTCHA or browser. Redirects
are not followed. A request that fails to reach 99minutos is sent once more within the budget.

The answer is a React Router stream, read by
[`decodeTurboStream`](../../core/transport/turboStream.ts), whose `kind` says what the search
found. `not-found` is the only missing shipment. `validate` means the tracker wants the
recipient's email, phone or name first, which the adapter reports as required input. `error`,
`multiple`, a shipment without its record and a reply about another shipment stay inconclusive.
`detail` holds the shipment's record and its history. A browser challenge, rate limits and other
HTTP errors keep their own failure kinds. Recognition uses the same lookup.

## Numbers

99minutos's tracker asks for the guía, the shipment's numeric tracking id. Archived lookups show
nine and ten digits; the adapter takes seven to ten. Its help page also describes lettered
layouts starting `99MEX` or `MX`, but none was seen in a lookup, so they are invalid without a
request. The search also resolves shops' order references, which can name another shop's
parcel: only a result whose tracking id is the requested guía is read. Nine and ten digits are
shared with TNT, DHL and several other carriers, so detection offers no 99minutos rule and
recognition is not asked for them; 99minutos tracking runs when the caller names the carrier.

## Notes

- Each row's provider code is the tracker's status name, such as `ToDelivery`, the key of its own
  wording table; the record carries the same names. The map is in [status.ts](status.ts).
- The record's status decides the stage, as on the tracker's progress rail. A record's code the
  tracker shows as an incident makes it a problem whatever the name.
- Rows are listed newest first, once each.
- Clocks are instants with their offset; the tracker shows them in the viewer's own zone.
- The estimate is a day, read from a station on until the delivery, in the country's main zone;
  one older than the newest row is dropped. Chile's and Peru's are left out: none was ever seen.
- For an international shipment the tracker sends the visitor to UPS with the shop's internal
  key, and the adapter hands the parcel over to UPS when that key is a valid UPS number.
- The destination's address is read from the record, and from the rows' remarks the courier a
  round is given to ("Asignada a …") and who took the parcel with their relation to the addressee
  ("Titular | …"). The origin's address, the stations, the remarks on the shop's collector and the
  stations' staff, the delivery evidence and the map are not read.

## Limitations

The tracker keeps a guía for a limited time, and no public one still opens. The `detail` layout
follows the page's own script, which reads the same record and rows as the service the tracker
used before.

## Links

The tracker opens a parcel at `tracking.99minutos.com/search/{number}` and goes back to its
search for an unknown one. Older lookups used the same path on `www.rastreo.99minutos.com` and
`beta.tracking.99minutos.com`, and `99minutos.com/tracking/{number}`; the library reads the
number from all of them.

## Live test

Set `NINETYNINEMINUTOS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/99minutos/adapter.live.test.ts`.
Optionally set `NINETYNINEMINUTOS_UNKNOWN_NUMBER` to check a guía 99minutos does not know.
