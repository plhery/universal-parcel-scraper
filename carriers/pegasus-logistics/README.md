# Pegasus Logistics Group

Pegasus Logistics Group shipments are tracked on its partner portal's guest tracker.

Pegasus Logistics Group carries expedited freight, forwards shipments and delivers white-glove and final-mile orders.

## Numbers

No public page shows one of its numbers, so there is no rule. The guest tracker takes whole numbers up to
2,147,483,647 and refuses anything else.

## How it works

The site's "Track My Shipment" button opens a guest page on the partner portal, which asks
`api/ShipmentTrackWithoutLogin/<number>` without a session. The adapter asks the same and reads the shipment: its
waybill, status, notes with their times, delivery time and scheduled delivery date. A lookup that fails to reach the
tracker or hangs gets one more try.

- HTTP 400 with "Invalid tracking no." is a number the tracker does not hold: not found.
- A shipment without notes or a delivery time has no history yet.
- Another 400 error, or a shipment under another waybill, is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer an unavailable tracker.

## Notes

- Notes are HTML without codes; the adapter reads their text, and the shared wording rules stage them. The status
  sets the current stage when the rules read it; otherwise the notes do.
- A time without an offset is kept as a wall clock, as the page shows it.
- The delivery time stands as a "Delivered" scan when no note says so. The scheduled delivery date stands until a
  delivery.
- Who signed is read once the shipment is delivered, and the weight in the unit the reply states. The addresses,
  whose layout no reply has shown, and the references, pieces and mode are left out.
- No public number is known, so the found reply is synthetic, in the layout the guest page's script reads, and no
  rule offers Pegasus Logistics Group.

## Links

`partners.pegasuslogistics.com/Tracking/ShipmentTrackingWithoutLogin?ID=<number>` opens one shipment.

## Testing

Set `PEGASUS_LOGISTICS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/pegasus-logistics`. The not-found check asks an invented number, or
`PEGASUS_LOGISTICS_UNKNOWN_NUMBER` when set.
