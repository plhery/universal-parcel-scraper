# Boxtal

Boxtal is a French shipping platform: online shops and individuals book parcels through it with
Mondial Relay, Chronopost, Colissimo, Relais Colis, UPS and other carriers, which collect and
deliver them under their own numbers. Its booking reference is tracked through its tracking page.

## How it works

1. `direct`: one `GET https://private-gateway.boxtal.com/v2.1/carrier/tracking/{reference}`, the
   lookup the tracking page makes. It needs no cookie, token, key or browser.
2. `retry`: the request once more when it fails to reach the site or hangs. The first try gets
   half of the budget, so the retry fits in the rest.

- A reference the tracker does not know gets HTTP 404 with a message naming it, read as not
  found. Any other 404, a redirect or a 410 is a moved route, and a firewall page or a 403 is a
  challenge.
- A found booking's `responseStatus` is null or successful; any other is a changed reply.
- Each parcel of the booking echoes the reference; a reply for another one leaves the answer open.
- Recognition makes the same request.

## Notes

- Boxtal relays the collecting carrier's scans: its text, detail and place, a wall clock with no
  offset, and a state letter of Boxtal's own. The letter decides the stage, by the label the page
  shows for it, and is kept as the provider code; letter Z, "Other", leaves the stage to the
  shared wording rules on the carrier's text. Letter C, in transit, also covers the delivery
  round, so a carrier's text the shared rules read as out for delivery ("Mise en tournée") gives
  that stage, in the result and in the status map alike. Boxtal files Mondial Relay's choice of
  a substitute relay under C but its forcing under D, exception; the parcel goes on to that relay,
  as Mondial Relay's own tracking has it, so both read as in transit. The name of a Chronopost
  service in place of a site ("Web Services", "CHRONOPOST NETWORKS") is no place, nor is the
  sender on its preparation scan, nor FedEx's kind of place ("FEDEX_FACILITY", "VEHICLE").
- Letter E, delivery attempt, also covers scans that are none, with the sub-status `OTHER`: "Instruction
  de livraison reçue" comes at the clock of the attempt it follows. The carrier's text alone stages
  those.
- Letter R, returned, also marks the start of a return ("Colis en retour expéditeur"), which reads as an
  exception. In a booking of one parcel, the scans after a return's are the way back: a delivery there is
  the parcel returned to its sender.
- A parcel waiting at a relay point, letter G, has its shop and town as the `pickup_point` when the
  place names both, as Chronopost's does ("TOWN - FR - SHOP"). Mondial Relay's names the town alone. Not
  for a booking of several parcels, nor on the way back to the sender.
- Scan clocks stay `local_time`, on French time for the French carriers Boxtal books. A row at
  exactly midnight, as the label's can be, carries its day alone.
- For a booking of one parcel, the carrier its tracking link points to becomes the delivery
  carrier, with the number beside the link when the link names it. The link carries the shipper's
  account, so it is not kept, nor is the shipper's order reference.

## Limitations

- No instants, expected delivery or proof of delivery.
- A booking of several parcels names no delivery carrier.
- Boxtal only has the scans the carrier sends it, often fewer than the carrier's own tracker.

## Numbers

A Boxtal reference is ten digits that start with the booking's date, the carrier's four-letter
code, four letters or digits and a country's two letters, such as FR within France or NO for a parcel
sent to Norway. Detection takes those with a valid date.

The tracker also answers a carrier's own number, such as Mondial Relay's eight digits. The adapter
refuses those: eight digits alone don't identify a parcel, and the reply can be about an older one.

## Links

A link to the tracking page with the reference in its `reference` parameter opens one booking.

## Testing

`npm run test:carriers:live -- carriers/boxtal`, with `BOXTAL_TRACKING_NUMBER` and optionally
`BOXTAL_UNKNOWN_NUMBER` set outside the repository.
