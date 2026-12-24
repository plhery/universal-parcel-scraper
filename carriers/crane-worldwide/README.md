# Crane Worldwide

Crane Worldwide shipments are tracked on its own public tracker.

Crane Worldwide Logistics is a freight forwarder based in Houston, Texas, with air, ocean, road
and e-commerce shipping, including parcel and returns operations. Its site is craneww.com.

## Numbers

Crane Worldwide publishes no number format, and its tracker takes house bills, bookings and other
references alike, so there is no rule.

## How it works

The tracker at `cview.craneww.com/track` (`webtracker.craneww.com` redirects there) asks
`cview-api.craneww.com/api/v1/Tracking/Shipments?trackingNumber=<number>&page=1` for the shipments the
number matches, then `Shipments/<id>` for the one it opens, without a session or CAPTCHA. The adapter
does the same: it takes the shipment Crane numbers so, or the only one listed under another of its
references, and reads its milestones that have happened. A lookup that fails to reach the tracker or
hangs gets one more try.

- An empty list is a number the tracker does not hold: not found.
- A listed shipment without a milestone that has happened has no history yet.
- A search that answers for another number, lists several shipments none of which carries the number,
  or a shipment the tracker then fails to open is inconclusive. HTTP 400 is a refused number, HTTP 429
  a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Milestones carry Crane's codes, which stage them; an unknown code is staged by its wording. The
  shipment's status sets the current stage when it says delivered.
- Milestone times carry the offset Crane states and are kept as instants; one without an offset is kept
  as a wall clock. The shipment's summary dates give the delivery milestone's local time with a `+00:00`
  offset, so only the day of the estimated delivery is read there, while the shipment is on its way.
- The service, the weight and the country of destination come from the shipment.
- Milestones with only an estimated date are still to come and are left out, as are remarks, references,
  invoices, the booking, the chargeable weight and the number of pieces.
- The found fixture is the public sample's reply with its references, invoices, booking and remarks
  removed.

## Links

The tracker shares a shipment as `cview.craneww.com/track/<number>`; a pasted link is read there.

## Testing

Set `CRANE_WORLDWIDE_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/crane-worldwide`. The not-found check asks an invented number, or
`CRANE_WORLDWIDE_UNKNOWN_NUMBER` when set.
