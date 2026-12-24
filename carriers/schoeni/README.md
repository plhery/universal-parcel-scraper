# Schöni Transport

Schöni Transport orders are tracked on its public tracking application.

Schöni Transport, from Rothrist, carries road freight in Switzerland and abroad and delivers online shops' goods.

## Numbers

The tracker takes a transport order's Track & Trace ID. No public page shows one or its layout, so there is no
rule. The adapter takes 4 to 64 letters, digits and hyphens with a digit.

## How it works

The application at `my.schoeni.ch/public/de-ch/track-and-trace` asks
`GET https://api.schoeni.ch/api/v1/tracktrace/<id>`, with no sign-in, key or CAPTCHA, and the adapter asks the
same. The reply holds the order (`shipment`) and its route for the map. The adapter reads the order's status
code, its history, its legs' effective loading and unloading times at their towns, and its expected unloading. A
lookup that fails to reach the API or hangs gets one more try.

- HTTP 404 with the message `TransportFile with Track & Trace ID <id> not found`, naming the ID asked, is not
  found. A 404 naming another ID is inconclusive; a 404 without that message is an unavailable tracker.
- An order without history or effective times has no history yet.
- A reply without the order, or HTTP 400, is inconclusive. HTTP 429 is a rate limit; a redirect, a sign-in or
  another HTTP answer is an unavailable tracker.

## Notes

- A history entry of type `ShipmentStatus` carries the status code and the page's label stands as its wording;
  statuses.json maps the codes. The warehouse codes `Dispatching` and `ReadyForDelivery` and an edit, `Updated`,
  move nothing. Another entry's own wording goes through the shared rules.
- The legs' scans are worded with the page's headings, `Laden` and `Entladen`. The last leg's unloading by an
  executed attempt is the delivery.
- The order's `Completed`, `Cancelled` or `Irregularity` status sets the stage whatever the scans say; otherwise
  the newest scan does.
- A time without an offset is kept as a wall clock, as the page shows it; a leg's effective date and time of day
  are one.
- The expected unloading is the estimated date of the last leg's newest attempt until it is unloaded or has failed, else the order's unloading date
  with its time window. A cancelled order has none.
- The sender's name, the recipient's name with the unloading address, and the goods' weight are read, and the
  size of a single piece; the page labels them in kilograms and centimetres. The loading address, contacts,
  references, who approved the order and the history's authors are left out.
- No public ID is known, so the found reply is synthetic, in the layout the application's script reads, and no
  rule offers Schöni.

## Links

`my.schoeni.ch/public/de-ch/track-and-trace/<id>` opens one order; the application keeps the ID in its path.
Without an ID it shows nothing, so the catalog's search page is the Track & Trace box on schoeni.ch.

## Testing

Set `SCHOENI_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/schoeni`. The not-found check asks an invented ID, or
`SCHOENI_UNKNOWN_NUMBER` when set.
