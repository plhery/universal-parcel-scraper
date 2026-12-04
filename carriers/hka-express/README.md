# HKA Express

Tracks shipments of HKA Express (海卡空通, 上海海卡空通供应链管理有限公司), the first-leg air and sea freight brand of
the YDH group (义达跨境): air freight to Japan, Korea, Europe, North America and Australia, and sea freight with
customs clearance, duties and delivery by DHL, UPS, FedEx and local carriers. Its site is hkaexpress.com. YDH's own
express waybills are the catalog's `ydh`, on another tracker.

## How it works

1. `direct`: one `POST https://mapi.hkaexpress.com/dtms-core/tracking/officialWebsite` with
   `{"logisticsNo": <number>, "lan": "cn"}`, the request the tracking page at `hkaexpress.com/trajectoryQuery.html`
   makes. No session, key, CAPTCHA or browser.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- `ReturnValue` 0 with `cMess` 订单不存在 (no such order) and no order is not found. Any other value but 1, such as
  the -5555 of a refused request, is an unfinished lookup.
- Only an order whose `trackingNbr` is the number asked is read. Rows are ordered newest first by their clocks.
- The reply names no zone and rows abroad can come on the destination's clock, so a clock without an offset stays a
  wall clock; one with an offset is kept as its instant.
- Rows are staged by the shared wording rules; the carrier's own wordings have not been seen.

## Limitations

- No HKA Express shipment has been seen found under a public number: the found reply is read in the layout the
  tracking page's script reads, the same envelope as CNE's tracker. The live check covers the route and its not-found
  answer.
- No delivery estimate, weight or hand-over number for the delivering carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

`hkaexpress.com/trajectoryQuery.html?logisticsNo=<number>` opens one shipment: the home page's tracking box builds it.

## Testing

Set `HKA_EXPRESS_TRACKING_NUMBER` (and `HKA_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/hka-express`.
