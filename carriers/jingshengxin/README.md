# Jingshengxin International Supply Chain

Jingshengxin International Supply Chain (景盛鑫国际供应链) is a Chinese forwarder whose site is jsxguoji.com. Its tracking box sends the number to its own T6 server (T6国际物流专线管理系统) at 120.76.43.89:8480, which answers over plain HTTP only.

## How it works

1. `direct`: two form posts, as the tracking page at `http://120.76.43.89:8480/track` sends them, with no cookie, token
   or CAPTCHA: `POST /trackList` searches the number in the waybill's six number fields, and
   `POST /trackItem` gives the timeline of the waybill found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The requests, the not-found answer (`{"code":0,"data":[],"count":0}`), the reply's checks and the
rows' clocks are the platform's, in [`t6.ts`](../eudore/t6.ts), which [Eudore](../eudore/README.md)
also uses. No number layout is published, so the adapter accepts what the search takes: 6 to 40
letters and digits.

## Notes

- The T6 server has no host name of its own: the site sends the number to its address, over plain HTTP.
- Rows give no zone: each keeps its wall clock in `local_time` and is dated on its place's clock,
  or on Beijing's when it names no place. The Australian delivery service's rows open with their
  depot or town in 【】, which is their place.
- The line's own wordings are in [`statuses.json`](statuses.json); the vessel, port, date or depot
  some rows name stands as "…" there, and the map reads it as any. Other rows take the shared wording rules, and
  a row they do not read has no stage. The rows that push the parcel's details to the Australian
  delivery service come after customs released it, so they read as in transit, not as a new booking.
- The search gives the destination country and the delivery's postcode (`receiver_address`); whoever a
  delivery's words name is `signed_by`. The FBA shipment id and the references are left out.

## Limitations

- No delivery estimate or weight, and no delivery carrier: the rows name the Australian delivery
  service's step but not the service.

## Numbers

`J`, the year and month the line took the order, and seven digits. No public page shows one, so
the corpus holds a made-up number in that layout. The rule is low: HTTP recognition asks the
tracker whether it holds the number.

## Links

The T6 tracking page opens the number from its `waybillnumber` parameter.

## Testing

Set `JINGSHENGXIN_TRACKING_NUMBER` (and `JINGSHENGXIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/jingshengxin`.
