# Purolator Freight

Purolator Freight is the less-than-truckload arm of Purolator, the Canadian courier. Its tracker at
freight.purolator.com runs on Carrier Logistics' FACTS. The adapter reads a PRO from its XML trace.
Purolator parcels and their PINs belong to [Purolator](../purolator/README.md).

## How it works

1. `direct`: one `GET https://freight.purolator.com/scripts/cgiip.exe/protracexml.htm?pronum={PRO}`,
   the same trace [Ross Express](../ross-express/README.md) and
   [Dohrn Transfer](../dohrn-transfer/README.md) answer on their FACTS hosts. It needs no login,
   cookie or CAPTCHA. The reply is an XML document labelled ISO-8859-1: the shipment with its
   lifecycle and its history, newest first, or an error naming the number.
2. `retry`: one more read after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The reply's PRO must be the PRO asked. A shipment found under another reference is
  inconclusive.
- "Invalid pronumber" followed by the PRO asked is the only not-found. A redirect, a missing
  route, an empty reply, a WebSpeed error page, a block page and a rate quote keep their own
  failure kinds.

## Notes

- Each history row has an ISO date, a 24-hour time, a wording and a remark. Clocks carry no zone
  and the network spans several, so they stay local times. A row without a time keeps its day.
- The remark is the place: the consignee's town and province on the delivery, a terminal
  ("Regina", "Toronto Vulcan Hub") elsewhere. "In Transit", "Customer Care Center" and
  "Delivering Terminal" name none.
- "Manifested" and "Trailer Arrived" follow trailers, not the freight: the trace lists them at
  other terminals after "Out For Delivery", and after the delivery. They keep the stage of the
  row before them, as do the appointment notice and the billing row.
- The lifecycle or the delivered flag settles a delivery. Otherwise the newest staged row leads.
- The weight is given in pounds, as on Purolator Freight's bill of lading, and kept in kilograms.
- The consignee's town becomes the recipient's address, and who received a delivered shipment
  signs for it. The bill of lading and purchase order numbers, the shipper's town, the terminal
  codes, the pallets and pieces, and the delivery's clock and status line are not read.

## Limitations

- No offsets, no estimate, no sender and no recipient's name.
- A PRO reaches the adapter when it is filed under Purolator Freight: ten digits are a length many
  carriers share, so no rule claims them and preflight does not ask it.

## Numbers

A Purolator Freight PRO is the number of its bill of lading. The PROs seen are ten digits, and
the adapter takes ten digits that do not start with 0. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The shipment page opens a PRO from `wpro1` on `boldetail.htm`, and the tracker's older pages take
it as `pronum` or `wpronumb`, on freight.purolator.com and its former host purolatorfreight.com.

## Testing

`npm run test:carriers:live -- carriers/purolator-freight`, with
`PUROLATOR_FREIGHT_TRACKING_NUMBER` optionally set outside the repository.
