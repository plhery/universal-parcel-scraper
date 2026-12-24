# Trans Express

Trans Express is a Sri Lankan courier in Colombo that delivers across the island and collects cash
on delivery.

## Numbers

Its tracker takes the waybill number, for cash-on-delivery and domestic parcels alike. The page
describes domestic waybills as opening with `WD` or `WE`, and cash-on-delivery ones as opening with
`A`, `B` or `R`, or as 8 digits. It does not say how long a waybill is and no public page shows a
real one, so the adapter takes six to twenty letters and digits, digits among them, and there is no
detection rule. The page's two placeholders are in [`numbers.json`](numbers.json).

## How it works

1. `direct` posts `{"url": "/v1/orders/public/track/<number>", "basePath": "CORE"}` to
   `https://tracking.transexpress.lk/api/get`, the page's proxy to its order service. No session is
   needed.
2. `retry` asks once more when the request did not reach the service.

HTTP 400 with "No order found" is a waybill Trans Express does not hold. Another refusal, or a page
in place of the reply, is not.

## Notes

- The page offers domestic and cash-on-delivery searches, but both ask the same lookup and only
  check the parcel's kind afterwards.
- The reply must name the waybill asked.
- A parcel without rows has its own state and the time it changed, which the page shows as its only
  row; the adapter does too.
- Rows name their state without a code, as words or as `OUT_FOR_DELIVERY`. The map in
  [`statuses.json`](statuses.json) holds the states the tracker app names, because the shared
  wording rules misread several: "HO" is the head office, so its clearance is no customs hold, and
  "Returned to Branch" is a rider's parcel back at the branch that delivers it.
- A row's comment stays with the row. The member of staff who entered it, the recipient's phone and
  the order's own number are not read.
- The sender is the reply's client, the account that handed in the order.
- The address holds the street; the town and its district come from their own fields.
- Times without an offset are wall clocks in Sri Lanka.

## Limitations

No public number is known, so the found fixture is synthetic, in the layout the page's script reads.

## Links

The tracker reads no number from its address, so there are no tracking links.

## Testing

```sh
TRANS_EXPRESS_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/trans-express-lk
```

`TRANS_EXPRESS_UNKNOWN_NUMBER` replaces the unknown waybill the not-found test asks.
