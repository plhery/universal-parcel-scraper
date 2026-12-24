# Total Transportation & Distribution

Total Transportation & Distribution, or TTD, is a less-than-truckload and truckload carrier in
Rancho Cucamonga, California. It serves California, Arizona and Nevada and runs to Toronto,
Montreal and Calgary. Its tracker carries the name Total Transportation. Its site is ttdwest.com.
The adapter reads a PRO from TTD's XML trace on Carrier Logistics.

## How it works

1. `direct`: one `GET https://tracking.carrierlogistics.com/scripts/tot.pol/protracexml.htm?pronum={PRO}`,
   the trace [Ross Express](../ross-express/README.md) answers under its own path on the same
   host. It needs no login, cookie or CAPTCHA. The reply is an XML document labelled ISO-8859-1:
   the shipment with its lifecycle and its history, newest first, or an error naming the number.
2. `retry`: one more read after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The reply's PRO must be the PRO asked. A shipment found under another number is inconclusive.
- "Invalid pronumber" followed by the PRO asked is the only not-found. A redirect, a missing
  route, an empty reply, a WebSpeed error page, a block page and a rate quote keep their own
  failure kinds.
- The PROs are densely used: a short invented number usually finds someone else's shipment.

## Notes

- Each history row has an ISO date, a 24-hour time, a wording and a remark. Clocks carry no zone,
  so they stay local times. A row without a time keeps its day.
- The remark is kept as the location when it is a town and state, as on the pickup and delivery
  rows. Elsewhere it names a terminal by a short name ("Rancho") or no place ("On Local Delivery
  Truck", "Delivering Terminal").
- "En-route" is listed between "Out For Delivery" and the delivery, with the terminal as its
  remark, so it can be a delivery run as well as a line haul. It keeps the stage of the row before
  it, as the appointment notice does.
- The lifecycle or the delivered flag settles a delivery. Otherwise the newest staged row leads.
- The weight is given in pounds and kept in kilograms.
- The consignee's town and ZIP code become the recipient's address, and who received a delivered
  shipment signs for it. The references and quote number, the shipper's town, the terminals, the
  pallets and pieces, and the delivery's clock and status line are not read.

## Limitations

- No offsets, no estimate, no sender and no recipient's name.
- A PRO reaches the adapter when it is filed under Total Transportation: a plain number is a shape
  many carriers share, so no rule claims it and preflight does not ask it.

## Numbers

A PRO is a whole number. The trace reads it as one and answers a number with a leading zero for
the number without it, so the adapter takes up to ten digits without a leading zero. The samples
and their sources are in [`numbers.json`](numbers.json).

## Links

The tracker's shipment page opens a PRO number from its `wpro1` parameter, and its entry page
from `pronum`.

## Testing

`npm run test:carriers:live -- carriers/total-transportation`, with
`TOTAL_TRANSPORTATION_TRACKING_NUMBER` optionally set outside the repository.
