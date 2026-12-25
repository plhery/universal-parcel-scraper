# Vnlin

Vnlin (合联国际) is a Guangzhou e-commerce carrier from China to the Gulf states, with its own
customs clearance, warehouses and last mile there through VNLIN SHIPPING in Dubai. Tracked through
the tracking page on vnlin.com.

## How it works

1. `direct`: one POST of `documentCode={number}` to `https://www.vnlin.com/trackIndex.html`, the
   request the page's form sends. It needs no session or credentials.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- The results must name the requested whole waybill; another waybill is inconclusive.
- A waybill Vnlin does not hold gets the page as the form shows it before any search, so that
  reply is inconclusive with `portal_not_found`, never not found. A block page, a refusal, a rate
  limit or a redirect is never not found either.
- Detection does not offer the carrier, so preflight does not ask the adapter.

## Notes

- The summary gives the destination country and a status code; a code the map knows sets the
  current stage, else the newest scan does. Scans carry no code, so their remarks are mapped.
- Scan times are wall clocks with no zone, returned as `local_time` for the facade to date by the
  scan's place or the destination.
- The first scan's place reads "ShipmentInf", a cut "Shipment Information", and is dropped.
- The page's results script posts to `cacuTranserFee.php`, the site's freight fee calculator,
  which answers any waybill with a weight format error. The adapter reads the results the page
  itself renders instead.
- The summary has cells for a receiver's name, an agent number and a phone number. The first two are empty in
  the sample's reply, and the page does not say whether the receiver is the consignee or who took the parcel,
  so none of them is read.

## Limitations

- No estimate, service, proof of delivery or delivery time apart from the last scan.

## Numbers

The one public waybill is CNB and eight digits, too few to claim the shape. The sample and its
source are in [`numbers.json`](numbers.json).

## Links

The tracking page takes the waybill in its form, so no address opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/vnlin`, with `VNLIN_TRACKING_NUMBER` and optionally
`VNLIN_UNKNOWN_NUMBER` set outside the repository.
