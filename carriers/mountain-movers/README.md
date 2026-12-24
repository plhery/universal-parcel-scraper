# Mountain Movers

Tracks Mountain Movers' loads by its load number or the moving carrier's PRO number.

Mountain Movers Transportation & Logistics, based in Flower Mound, Texas, arranges truckload, LTL,
expedited and intermodal freight in the United States. Its site is mymmtl.com.

## How it works

Mountain Movers runs its loads on Hyperion TMS, 3PL Systems' transport management system for
freight brokers, and its site links the system's public tracking page,
`mountainmovers.hyperiontms.com/shipmenttracking`. Every broker on the system has such a host, so
[hyperion.ts](hyperion.ts) holds the request and the reader the brokers share, and each broker's
adapter names its host:

1. `direct`: `GET https://mountainmovers.hyperiontms.com/api/home/tracking?type=<kind>&trackingnumbers=<number>`,
   as the tracking page asks it. It needs no cookie, token, key or browser. The page searches by
   load number (`0`), shipper number, PO reference or PRO number (`3`); the adapter asks by load
   number first when the number is ten digits or fewer, then by PRO number.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half of
   the budget.

The reply is a list of load summaries, and `[]` for a number without a load. A load counts only
when its `clientLoadId` is the number asked by load number, or its `proNumber`, which can list
several numbers, holds it. Two loads for one number are inconclusive.

## Notes

- No Mountain Movers load has been seen. The host answers an invented number with an empty list;
  the reader is tested against the reply the vendor documents for the lookup and against
  [TFWW's](../tfww/README.md) live reply for a public load.
- A load the broker has delivered and closed reads Completed, which the vendor's status list leaves
  out. It counts as delivered, in the delivery's town. On the load seen its status date was empty,
  so that row has no day.
- A summary holds the status, its three status dates, the pickup and delivery dates and places,
  the carrier and its PRO number, and the freight. It has no scans, so the status is the only row.
  The status's own date gives the row its day: the delivery date for Delivered, the pickup date
  for In Transit and the dispatch date for Dispatched. A date's clock is dropped because no date
  names a zone, and the delivery's day, or the day of its appointment window, is the estimate until
  the load is delivered.
- A delivered or unloading load is placed in the delivery's town, and a loading one in the
  pickup's. The delivery's whole address is read as the recipient's; the pickup's is not.
- When the reply names one carrier the catalog tracks, by its SCAC, and one PRO number, the result
  hands the parcel to that carrier, which holds the scans. The SCACs are the catalog's
  ([scac.ts](../../core/catalog/scac.ts)). A load can also list its insurer's SCAC: the carrier is
  then the one whose tracking link (`carrierTrackingURL`) holds the PRO number.
- The site's newer tracker, `work.mymmtl.com/track`, asks `GET https://work.mymmtl.com/api/track/{number}`
  for one summary with clocks in no stated zone, and answers an unknown number with HTTP 404. It
  takes Mountain Movers' PRO numbers, Amazon tracking numbers and PO references; the adapter does
  not ask it.

## Limitations

- Shipper numbers and PO references name no load in the reply, so they are not asked.
- The weight has no unit in the reply, so it is not read. Pieces and packaging are not kept.

## Numbers

Mountain Movers publishes no format, and no public page shows one of its numbers, so there is no
rule. Detection never offers the carrier: parcels reach it by an explicit carrier or a link.

## Links

A work.mymmtl.com link to `/track/<number>` names Mountain Movers, and the page tracks the number
it holds. A link holding several numbers is not read. The Hyperion tracking page opens a load
number from `loadnumber` and a PRO number from `pronumber`.

## Testing

`npm run test:carriers:live -- carriers/mountain-movers` asks about an invented number, or
`MOUNTAIN_MOVERS_UNKNOWN_NUMBER`, and reads `MOUNTAIN_MOVERS_TRACKING_NUMBER` when it is set
outside the repository.
