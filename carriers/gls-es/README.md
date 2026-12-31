# GLS Spain

GLS Spain's shipments, tracked by number and delivery postcode through the service behind
its tracking page, mygls.gls-spain.es. The same service answers GLS Portugal's shipments with
a Portuguese postcode, and GLS Portugal's tracking page, mygls.gls-portugal.pt, is the same
app, so GLS Portugal is this carrier too: its name, Portugal and its links lead here. A
carrier of its own on Lisbon's clock would also split the clock the GLS networks share.

## How it works

1. `direct`: one `POST https://api.consignee.gls-spain.es/api/v5/expeditions/find` with
   `{"find":{"reference":number,"destination":{"address":{"postalCode":postcode}}}}`, as the
   tracking page sends it, in its English locale. The JSON reply carries the shipment's state
   and its whole history. No cookie, session, account or browser is needed.
2. `retry`: one more try when the request fails to reach GLS or hangs. The first try gets
   half of the budget.

- The page signs each request: `X-Timestamp` is the current instant and `X-Signature` the
  hex HMAC-SHA256 of `POST`, the path `/expeditions/find` and that timestamp, one per line.
  The key is a secret every visitor's page receives from Firebase Remote Config; the adapter
  includes it with the maintainer's approval. The service refuses a timestamp minutes off
  its clock, so every try signs anew.
- The postcode is required. The service looks up the whole number with it: a number or
  postcode one character off is not found. It matches a Portuguese postcode only as
  `9999-999`, so seven digits without the hyphen, or with a space, are sent in that form;
  the first four digits alone are not found.
- A number GLS does not know with that postcode returns HTTP 404 with its `notFound` error:
  `NotFoundError`. Any other error reply or web page is inconclusive, and a bot check is a
  challenge. A rejected signature is HTTP 401 or 403, which the transport reports as a
  challenge.
- No recognition: without the postcode the service answers nothing.

## Notes

- The service also answers a GLS group parcel number, its eleven digits or the twelve of its label, for a
  parcel from another country: [GLS](../gls-ch/README.md)'s adapters ask it for the point such a parcel waits at.
- The service matches the shipment number, a parcel's barcode or the sender's reference, and
  the reply names its shipment number but does not echo every barcode or reference. The
  shipment number is returned as `canonical_tracking_number` when the lookup used another.
- Each scan carries a state code, the same as the shipment's current state. The codes are
  mapped in [status.ts](status.ts); `incidence` scans are read by their sentence, which says
  whether nobody was in, the parcel was refused, it was sent on to a GLS point or a public
  holiday puts the round off. A scan that plans the delivery for the next day is in transit,
  under `onDelivery` and `incidence` too. `stored` is
  left to the shared wording rules.
- The state heads the result, as it heads the page, unless it is behind: a state only older
  scans carry gives way to the newest scan. An incidence stays the state after the scan that
  resolves it, such as the delivery agency's arrival after the parcel missed it.
- Clocks carry `Z`, and the page shows them in the reader's zone, so they are kept as
  instants.
- The reply lists the scans newest first, but scans of one minute oldest first: the depot's
  scan above the round that leaves it, an absence above the redirect to a GLS point it led to.
  The adapter turns those newest first, so their tie order follows the parcel.
- The weight, the estimated delivery day and the name and address of the GLS point a parcel
  waits at are kept. The point is named only when the scan that left the parcel there names it
  too; otherwise the reply's point is the destination depot.
- No scan names a place. The parcel's last arrival at the delivering agency and the rounds since
  are in that agency's town (`agency.address.locality`). An arrival before it can be another
  agency's, as can every scan of a parcel sent on or back.
- The point's `schedules`, lines as "Mon to Fri, 10:00 to 14:00 and 17:00 to 20:00", are its hours
  while the parcel waits there. "Mon a Sat" is GLS's own mix of languages. No line names Sunday,
  which stays unknown, and a point with a line in its own words has no hours. The map of the
  tracking page lists every point in the same form (`POST /parcelShops/find`, signed the same way).
- A scan's reason (`reaseon`, as GLS spells it) follows its sentence in brackets.
- The sender's name, the destination's name, address and country, as far as the reply gives
  them, the notes for its delivery, who received a delivered parcel and, while the parcel waits at
  the point, its PIN and last day to collect are read. Anyone's phone or e-mail, the receiver's identity document, the
  point's QR code, the sender's reference and what is to be paid at the door are not.

## Numbers

The shipment number is the expedition number (`codexp` in GLS Spain's web service): ten
digits starting `1`, nine digits on older shipments. Labels also carry a 14-digit `codbarras`
starting `61`, the sender's seven-digit prefix and its own count, or `31`. The barcode of one
parcel is those fourteen digits, three for its place in the shipment and GS1's check digit, as the
web service's [documentation](https://github.com/Comunitea/python-asm/tree/master/doc) describes
it, and the tracker answers it too. The sender's reference works as well. The shorter numbers have
no check digit, and their lengths are shared with several carriers. Low rules suggest GLS Spain
for ten digits starting `12` to `15`, for fourteen starting `61` and for the eighteen of a parcel's
barcode. The ten digits are a
counter that rises by ten to fifteen million a month, so the rule takes only the run of current
shipments: numbers below it are too old to be tracked, and the postcode of a parcel of another
carrier is not asked for in vain. The rule has to take `16` before the counter gets there. The user
picks GLS Spain, since recognition cannot ask without the postcode. A sender can track its own barcodes,
as [4PX](../four-px/README.md) does. The same counter numbers GLS Portugal's shipments. A
universal provider that names GLS Spain for any fourteen digits names it, and so does one that
names it for two letters and eight digits, a sender's reference shaped like GLS Italy's
shipment numbers.

## Links

The link opens the parcel at `mygls.gls-spain.es/e/{number}/{postcode}/es`, the page the form
of GLS Spain's tracking page opens. Without the delivery postcode it opens that form on
gls-group.com: a page given the number alone ignores it. Notifications link to
`mygls.gls-spain.es/e/{number}/{postcode}`. The number and the postcode are read from these links, the number alone from
older `mygls.gls-spain.es/e/?codigo={number}` links, which now land on a not-found page, and
from the group tracker's `?match=`. GLS Portugal's links take the same forms on
`mygls.gls-portugal.pt` and the group tracker's Portuguese pages.

## Limitations

- A reference with characters other than letters and digits cannot be looked up.
- A shipment forwarded or returned under a new number is not followed.
- No scan location or service name.
- The service refuses searches from some networks, such as a data centre in Germany, with
  HTTP 403 and `Expedition search forbidden`, which is a challenge. Enabled universal
  providers remain available.

## Testing

```sh
GLS_ES_TRACKING_NUMBER=... GLS_ES_POSTCODE=... GLS_ES_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/gls-es
```
