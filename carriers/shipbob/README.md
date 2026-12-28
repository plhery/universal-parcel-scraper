# ShipBob

ShipBob stores and ships the orders of online shops from warehouses of its own, with last-mile
carriers such as GOFO and USPS. A shop's buyers follow their parcel on ShipBob's page under ShipBob's
own number. Tracked through the service behind that page.

## How it works

1. `direct`: `GET https://api.shipbob.com/tracking/api/v1/tracking/{number}`, the JSON the page itself
   reads. No account, key, session or browser is needed. `…/{number}/brand-assets` then gives the
   shop's name, where the shop has set it for the page; the history does not depend on that reply.
2. `retry`: when ShipBob cannot be reached or hangs, the first request is made again once. The first
   try gets half of the budget.

- A number of ShipBob's form that it does not hold gets HTTP 204 without a body, and any other form
  HTTP 400 with "Invalid tracking number format."
- The reply's own number must be the whole number asked.
- A parcel ShipBob lists without a scan is reported as listed, with the last-mile carrier's number
  where the listing has one.
- Recognition reads the history alone.

## Notes

- ShipBob files each scan of the last-mile carrier under one of its steps and keeps the carrier's
  words beside it. The step gives the stage, unless the words say more: a hand-over to the carrier,
  customs, a missed round, a wait at a pickup point or a return.
- Times are true instants in UTC, whatever clock the last-mile carrier writes.
- Amazon Shipping's codes are written out: "ArrivedAtCarrierFacility" is "Arrived at carrier
  facility". Its "Departed" just after the parcel was put on the van is the start of the round.
- ShipBob can list one scan two or three times: without its words, with the destination in place of
  the scan's own, or without USPS's delivery window. The fullest copy is kept.
- Each last-mile carrier writes places its own way. American ones are written as "Town, ST, US", and
  ZIP codes and the street of ShipBob's own warehouses are left out. A town GOFO names alone takes
  its state from another scan of the parcel.
- The estimate is the day on the clock of the newest scan's state, with the hours USPS announces for
  the round. SpeedX's is a bare day written as midnight UTC. A day the scans have passed is dropped.
- `delivery_carrier` and `delivery_tracking_number` are the last-mile carrier and its own number. OSM
  Worldwide's parcels are USPS's to track.

## Numbers

A number is `SB` and fifteen letters or digits, as the page checks them. The numbers of archived
tracking links open with `SBA` and end in `P` and three digits, and `shipbob-1` asks for both.

## Limitations

- The other parcels of the same order (`…/{number}/related-shipments`) are not read.
- ShipBob's support serves the shops. A recipient's questions go to the shop, so no help page is
  linked.

## Links

`track.shipbob.com/tracking/{number}` opens the parcel, and so does `track.shipbob.com/{number}`.

## Testing

`npm run test:carriers:live -- carriers/shipbob`, with `SHIPBOB_TRACKING_NUMBER` and optionally
`SHIPBOB_UNKNOWN_NUMBER` set outside the repository.
