# 1 Best Logistics

Tracks 1 Best Logistics's loads by its load number or the moving carrier's PRO number.

1 Best Logistics is a logistics firm in Irvine, California, that arranges freight. Its site, 1bestlogistics.com, links its customer login on Hyperion TMS, the transport management system it runs
its loads on, at `1bestlogistics.hyperiontms.com`.

## How it works

The adapter is the platform's ([hyperion.ts](../mountain-movers/hyperion.ts)), which
[Mountain Movers](../mountain-movers/README.md) also uses, with this broker's host:

1. `direct`: `GET https://1bestlogistics.hyperiontms.com/api/home/tracking?type=<kind>&trackingnumbers=<number>`, as the
   tracking page asks it: by load number first when the number is ten digits or fewer, then by PRO
   number. It needs no cookie, token, key or browser.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half of
   the budget.

## Notes

- No 1 Best Logistics load has been seen. The tenant answers an invented number with an empty list, which
  the adapter reads as not found; a found load is read in the layout of the vendor's documented reply.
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

No public page shows one of its load or PRO numbers, so there is no rule and the corpus holds no
sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a link to its
tracking page, which opens a load number from `loadnumber` and a PRO number from `pronumber`.

## Testing

`npm run test:carriers:live -- carriers/1-best-logistics` asks about an invented number, or
`ONE_BEST_LOGISTICS_UNKNOWN_NUMBER`, and reads `ONE_BEST_LOGISTICS_TRACKING_NUMBER` when it is set outside the repository.
