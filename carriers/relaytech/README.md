# Relay

Relay, run by Relay Technology, delivers marketplace and retailer parcels in the UK, Vinted's
among them, through its own couriers and a network of shops where parcels are dropped off and
collected. Tracked through the lookup its tracking app makes, with the delivery postcode.

## How it works

1. `direct`: one
   `GET https://relay-production.relaytechapis.co/v0/customer-portal/shipments/{ID}?postcode={postcode}`,
   as the tracking app at `track.relaytech.co` makes it. It needs no cookie, token, key or
   browser. The JSON reply is the shipment, with its scans in `events`.

- Every lookup needs the postcode, but a parcel can be added without one. Without it the
  tracker opens nothing, so the adapter makes no request and reports `input_required`, and
  enabled universal providers answer instead. The postcode goes as typed, trimmed and in
  capitals, as the app sends it.
- An unknown ID and a missing, malformed or wrong postcode all get the same 404,
  `{"detail":"No order was found for that tracking number"}`. That answer does not show the
  parcel is missing, so it is `indeterminate` (`portal_not_found`) and enabled universal
  providers can still answer.
- FastAPI's bare `Not Found` and the gateway's plain-text 404 are a moved route. A web page in
  place of the JSON is a block, whatever its status.
- Failures drop the request and response details `fetchBounded` attaches: the address holds
  the postcode.
- The shipment must answer to the ID asked, as its tracking ID, label ID or barcode.
- There is no recognition, since every lookup needs the postcode.

## Notes

- The shipment's fields come from the tracking app's script. Each scan has a `status` code, the
  words the page shows for it in `status_display_slug` and a `timestamp` the app reads as an
  instant. A timestamp with an offset keeps it; one without stays `local_time`, with no zone
  assumed. A slug shown as one, such as `out-for-delivery`, is put into words.
- `delivery_status` stages the parcel, with the same codes as the scans. A delay has no stage of
  its own, so a delayed parcel keeps the stage of the scan before.
- Today's arrival window becomes the expected delivery while the parcel is on its way and the
  window has not passed its newest scan. Without one it is the day the app gives: the day of a
  new attempt (`expected_delivery_date`), or the day the parcel was put on a route, which the app
  calls "expected to arrive today". Out for delivery, the courier's estimate stands in. Clocks
  without an offset are not read. `estimated_network_arrival_window` is how long the shop's
  parcels usually take to reach Relay, not this parcel's day.
- The app words the reason of a return (`rts_reason`) and of a delay (`delayed_reason`) itself.
  Its words follow, in brackets, those of the return's first scan and of the delay that holds the
  parcel; the delay's reason goes once the parcel moves, and the stored scan keeps its row.
- `collected_by_customer` on a parcel whose objective is `return_to_sender_customer_collection` is
  the seller's collection: the app says the order was returned to the seller, so it reads returned.
- A parcel sent for collection gets its shop as the pickup point, and `collection_deadline_at`, until
  when the shop keeps it, as its deadline. The shop a seller dropped a parcel off at is not one. Nor is
  the shop once the parcel comes to the recipient's address instead or goes back, or the one where the
  seller collects a return, unless the seller's postcode was given.
- The recipient's address is read: its street lines, then the town and postcode, and its country,
  the destination. A courier's note
  on a scan, such as where the parcel was left, follows its words in brackets.
- The delivery note is the courier's note on the delivery, else the safe place the recipient asked
  for (`safe_place_preference`) and their note to the courier, the shipment's own `courier_note`.
- `brand_name`, the retailer the app names, is the sender, except on a parcel its seller dropped off
  at a shop: there it is the marketplace.
- The address's coordinates, where the courier stood at the delivery, the building's entry code and
  proof-of-delivery photos are not kept. The code the courier asks for at the door
  (`delivery_code`) isn't a pickup code and has no field.
- The sender's postcode opens a parcel too; the reply's `viewer` says which side asked.

## Limitations

- No scan locations and no weight.
- Return numbers start with `RET`. The app reads them from
  `…/customer-portal/inbound-shipments/{number}`, which needs no postcode and answers
  `{"detail":"Return not found"}` for an unknown one. No public return number shows their full
  shape, so detection does not claim them and the adapter does not read them.
- The form asks for a UK postcode, while the server-side check takes any country's.

## Numbers

Relay's tracking IDs are `RELR` and eight capital letters and digits. No other carrier's
numbers start with Relay's prefix, so `relaytech-1` claims them. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

The tracking app opens one parcel at `track.relaytech.co/orders/{ID}` and asks for the postcode
before it shows anything. Relay's own form adds the postcode as `pcv`, and so does the catalog link
of a parcel whose postcode is known. A pasted link gives it with the number.

## Testing

`npm run test:carriers:live -- carriers/relaytech`, with `RELAYTECH_POSTCODE` and
`RELAYTECH_TRACKING_NUMBER` or `RELAYTECH_UNKNOWN_NUMBER` set outside the repository.
