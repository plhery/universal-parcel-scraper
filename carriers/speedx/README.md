# SpeedX

Tracks SpeedX's `SPX` numbers through the public tracking page, without an account, a key
or a browser.

## How it works

1. `direct`: `GET https://tracking.speedx.io/{number}` with the header `RSC: 1`. The page
   answers with its React Server Components rows (`text/x-component`) instead of HTML.
   The rows hold one shipment view whose `data` object carries the number and its events.
   An unknown number gets the same page with "No tracking information for {number} is
   available at this time" instead: not found, after one request.
2. `retry`: the same request once more after a reply that proves nothing (below), an HTTP 500
   or 502, or a request that failed or ran out of its time. In the US evening the page takes
   up to about 25 seconds to render a parcel, and about one reply in four comes without the
   parcel's view though the next request may have it. Without a caller's budget the lookup
   gets 45 seconds: the first request keeps 25 of them and the retry gets the rest.

A parcel that waits at a parcelshop, or was collected from one, costs one more anonymous request, to
[Vinted Go's public map](https://vintedgo.com/en/carrier-locations?country=us&region=usa), for the shop's name
and address (`pickup_point`, [shop.ts](shop.ts)). SpeedX's page names neither, but the shop's own scans have its
position, and the parcelshops are Vinted Go's, whose map gives each shop's position too: the same position is
the same shop. The request holds the position and never the number, and the history stands without its answer.
The map also lists the shop's next three openings, which give a waiting parcel's `pickup_hours`: a weekday's hours for
a day it is open, since the list is the shop's ordinary week less the closures it entered and knows no other holiday,
and a closed date for a day the list passes over. The day of the third is left out, as the list may stop before that
day's second opening.

## Notes

- The server answers any path, malformed numbers included, so the shape is checked first.
- Cainiao follows the twelve-digit `SPX` numbers of AliExpress parcels from China, before SpeedX
  has more than the label, so detection lists [AliExpress](../aliexpress/README.md) as an origin
  beside SpeedX. The eighteen-digit ones may be other shippers' and list none.
- `data.trackingNumber` must equal the requested number, and the unknown-number sentence
  must name it. Two different shipment objects, or a shipment next to that sentence, are a
  changed page. Every page also carries Next's generic "404: This page could not be found"
  template; it says nothing about the number and is never read.
- Rows end only at a line feed, because Flight leaves U+2028 and U+2029 raw inside strings.
- An empty reply, or an error row where the view should be (the page failed while the server
  rendered it), proves nothing and is indeterminate. Next's not-found and redirect signals
  arrive as error rows too; they mean the route changed and are a changed page. A failed
  side component does not hide a view that rendered.
- In short spells SpeedX serves the number's page with neither the view nor the
  unknown-number sentence, and the same parcel answers in full minutes later. That page is
  indeterminate (no data yet) when its route names the requested number; a reply whose
  route does not is a changed page. Its reason says what came instead: a view without its
  number or events (`view_incomplete`), a route for another number (`other_route`) or
  neither (`unrouted`).
- Each event's `ts` is a UTC instant. It is written in the event's `timeZone`, where the
  page shows it, so a scan keeps its facility's clock. `localTs` restates the same instant
  and is not read; an event without a known zone stays in UTC.
- Event codes map through `status.ts`, then the event's category. Shipping Label Created
  is the shipper's label, and Pickup Requested the pickup the shipper booked, so both are
  `registered`, not `accepted` or in transit. The label names a SpeedX facility: once a pickup is booked or
  made in another town, or the first scan after the label stands in one, the label has no place, as the parcel didn't start there. At a parcelshop, Delivered to PUDO and Waiting for
  collection are the parcel ready for the recipient, Self picked up its collection, and Parcel expired in
  Parcelshop a hold that ran out uncollected, an exception before the return to the shipper. The drop comes
  minutes before the shop's scan, so with that scan after it, the drop is a notice on the round. Its note names a
  position too, but the driver's at the shop, so it is left out and every drop reads the same. Ship24 relays the
  drop without its code and files it under its delivered code; its wording reads as the map reads the code. After the return to the
  shipper, SpeedX books the collection from the shop under the shipper's pickup code, so a pickup, move or delivery
  after it is the return under way and reads as returned. Other codes stay unmapped
  for the shared wording rules. `statusMap` answers the app's review by code alone, so a code
  staged only by its category is not answered.
- The page prints each event's wording, then its note. A delivery's note says where the
  parcel was left. A failed delivery's can name the day it is tried again, which is the
  expected delivery until the next round.
- SpeedX can enter a delivery days late. Until then it writes a delay note (`57409`) each night, so a note
  dated after the delivery leaves the parcel delivered.
- The spot a delivery's note names is the `delivery_note` too, unless the parcel met the customer.
- The reply's recipient address is the recipient's town and state, and becomes
  `receiver_address`. The merchant whose account the parcel ships under is the sender, a marketplace such as
  Vinted for its own labels. Its reference, the delivery's coordinates, which are the recipient's door, and the
  proof-of-delivery links are not read; only a parcelshop's own position is. Its `country` is the country of the recipient's postcode, which the
  page's proof-of-delivery check uses, and becomes the destination country.
- `POST /api/tracks`, which the page calls too, returns only the latest event and is not
  used. An HTML reply means a page was served instead of tracking data, and is a
  challenge. A 404 or 410 means the page moved, never an unknown number.
- SpeedX's Android app (`com.speedx.drivers`, RouteRunner) is for its drivers. The
  anonymous page already carries the full history, so no app endpoint is used.

## Limitations

- Expired histories get the same sentence as unknown numbers.
- The view's delivery estimate, `edd`, was empty in every reply seen. A day there, alone or at
  UTC midnight, is the expected delivery; an instant at another clock is not read.
- Proof-of-delivery photos sit behind a recipient postcode check and are not fetched.

## Testing

`npm run test:carriers:live -- carriers/speedx` sends a well-formed unknown number. Set
`SPEEDX_TRACKING_NUMBER` to a real number to read one history.
