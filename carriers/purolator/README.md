# Purolator

Tracks individual Purolator PINs through the anonymous JSON endpoint used by the official portal.
Detection offers a 12-digit PIN starting with 0 to 6 only when it passes the Luhn check.
Three letters and nine digits suggest Purolator at low confidence, because TNT Australia's
domestic consignments share the shape: TNT's own tracking API files such numbers as TNT Australia
domestic. Prefixes other services use for the same shape are left to them. Among them is Cubyn's `CUB`: Cubyn was a French fulfilment service, now closed,
whose parcels are tracked under the number of the carrier it handed them to. Postmedia Parcel
Services' `BNI`, [Sendle](../sendle/README.md)'s `QSS` and
[ROZETKA Delivery](../rozetka-delivery/README.md)'s `RMP` are others.

## How it works

One POST requests descending package scans using the widget's public client key and browser
user agent. The search result's indexes must select exactly one matching package.
Ambiguous matches remain inconclusive. Purolator answers NOT FOUND both for numbers it never
issued and for PINs whose history it no longer keeps, so that reply stays inconclusive with the
reason `portal_not_found`, which tells it from an outage. AWS WAF can require an image
challenge; that failure is reported for routing fallback. It asks for one the more a parcel is looked up, and rarely
again an hour later. So the catalog asks for a parcel at most every three hours, and an hour after a failure.

## Notes

Scans retain the provider's newest-first order. Cross-country scan clocks without offsets
remain local wall times in the host's direct history archive. They provide no verified instant
for freshness checks or the dated timeline. A scan Purolator's own systems write, such as a label's,
names the carrier as its town, so only its country is kept. Each scan uses its own event code; unrecognized
codes keep their wording without inheriting an older milestone. The driver's collection at the
shipper's site, hours before the terminal records the pickup, is already accepted. Pickup availability is
distinct from parcel delivery: "Shipment delivered" (9000, or 9001 on a second round) also records the hand-over to a counter, minutes before
the pickup there opens (9550), so one that 9550 follows is ready for pickup and worded as delivered to the counter. Shipment-level weight is retained only for a single-piece
shipment. A shipment of several packages has the first one's number and lists them all: the result
names them, while the scans are the asked package's alone. The estimated delivery day, with the time or the evening's hours the page prints after it, is kept while the parcel is on its way,
also when that day has passed, as Purolator leaves it on a late parcel. It is dropped once a visit up to
that day was missed or the parcel is delivered, returned or waiting at a counter. Without a day the page can print a number of business days instead (`transitDays`), named as an unread
estimate since no day says where they start. A parcel handed to Canada Post has the number the page links there
(`lastEvent.partnerPin`, beside a scan whose reason is "CPC"). The destination country comes from the shipment, as do the recipient's name and
address, when a reply gives them. Who signed is read from the delivered package's delivery details.
References and the links to proof of delivery are excluded.

The reply names the counter a parcel waits at by its id alone (`holdForPickupLocationId`). The page asks a location
service of `www.purolator.com` for its name and address, which answers plain requests with a Cloudflare check, so the
result has no pickup point. The last day to collect is left out too: the scan's "5 business days" depend on each
province's holidays.

## Testing

Set `PUROLATOR_TRACKING_NUMBER` to an authorized real PIN, and optionally
`PUROLATOR_UNKNOWN_NUMBER` to a PIN the tracker does not find, and run
`npm run test:carriers:live -- carriers/purolator`.
