# TFWW

Tracks TFWW's loads by its load number or the moving carrier's PRO number.

TFWW is a logistics firm in Bolingbrook, Illinois, that arranges truckload, LTL, air and ocean freight. Its site, tfwwi.com, links its tracking page on Hyperion TMS, the transport management system it runs
its loads on, at `tfww.hyperiontms.com`.

## How it works

The adapter is the platform's ([hyperion.ts](../mountain-movers/hyperion.ts)), which
[Mountain Movers](../mountain-movers/README.md) also uses, with this broker's host:

1. `direct`: `GET https://tfww.hyperiontms.com/api/home/tracking?type=<kind>&trackingnumbers=<number>`, as the
   tracking page asks it: by load number first when the number is ten digits or fewer, then by PRO
   number. It needs no cookie, token, key or browser.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half of
   the budget.

## Notes

- The tenant answers an invented number with an empty list, which the adapter reads as not found.
  A load delivered and closed reads Completed, which counts as delivered (see
  [Mountain Movers](../mountain-movers/README.md)).
- The reply is one summary per load, without scans. Its status becomes the only row, dated by
  that status's own day and without its clock, since no date names a zone. The delivery's day is the
  estimate until the load is delivered.
- When the reply names one carrier the catalog tracks, by its SCAC, and one PRO number, the parcel
  is handed to that carrier for its scans.

## Limitations

- Shipper numbers and PO references, which the page also searches, name no load in the reply, so
  they are not asked.
- The weight has no unit in the reply, so it is not read, and the pickup's street and ZIP code are not kept.

## Numbers

The archived addresses of its quote page give load numbers, which the corpus keeps as samples.
They are plain serials of eight digits, so there is no rule. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracking page, which opens a load number
from `loadnumber` and a PRO number from `pronumber`.

## Testing

`npm run test:carriers:live -- carriers/tfww` asks about an invented number, or
`TFWW_UNKNOWN_NUMBER`, and reads `TFWW_TRACKING_NUMBER` when it is set outside the repository.
