# TODD International Express

TODD International Express (托得国际速运) is a Chinese forwarder whose site is cntodd.cn. Its tracking box posts to its tenant of the T6 platform (T6国际物流专线管理系统) on www.cntodd.top, which answers over plain HTTP only.

## How it works

1. `direct`: two form posts, as the tracking page at `http://www.cntodd.top/track` sends them, with no cookie, token
   or CAPTCHA: `POST /trackList` searches the number in the waybill's six number fields, and
   `POST /trackItem` gives the timeline of the waybill found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The requests, the not-found answer (`{"code":0,"data":[],"count":0}`), the reply's checks and the
rows' clocks are the platform's, in [`t6.ts`](../eudore/t6.ts), which [Eudore](../eudore/README.md)
also uses. No number layout is published, so the adapter accepts what the search takes: 6 to 40
letters and digits.

## Notes

- www.cntodd.top serves no HTTPS, so the tracker and its link use plain HTTP.
- Rows give no zone: each keeps its wall clock in `local_time` and is dated on its place's clock,
  or on Beijing's when it names no place. Rows are staged by the shared wording rules; a row they
  do not read has no stage.
- The search gives the destination country and the delivery's postcode (`receiver_address`); whoever a
  delivery's words name is `signed_by`. The FBA shipment id and the references are left out.

## Limitations

- The found reply is read as the platform's layout, which Eudore's sample shows: no parcel of this
  line has been seen found, and its own wordings have not been seen. The live check covers the
  endpoint and its not-found answer.
- No delivery estimate or weight, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The T6 tracking page opens the number from its `waybillnumber` parameter.

## Testing

Set `TODD_INTERNATIONAL_TRACKING_NUMBER` (and `TODD_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/todd-international`.
