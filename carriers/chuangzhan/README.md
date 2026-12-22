# Chuangzhan International

Chuangzhan International (创展国际) is a Guangzhou forwarder selling air and sea freight, duties-paid lines and warehousing in Europe and the United States. Its site, gzczcargo.com, serves plain HTTP only, so the catalog opens its tracker. Its tracker is its tenant of the T6 platform (T6国际物流专线管理系统), czgj.t6soft.com, whose login page names the line.

## How it works

1. `direct`: two form posts, as the tracking page at `https://czgj.t6soft.com/track` sends them, with no cookie, token
   or CAPTCHA: `POST /trackList` searches the number in the waybill's six number fields, and
   `POST /trackItem` gives the timeline of the waybill found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The requests, the not-found answer (`{"code":0,"data":[],"count":0}`), the reply's checks and the
rows' clocks are the platform's, in [`t6.ts`](../eudore/t6.ts), which [Eudore](../eudore/README.md)
also uses. No number layout is published, so the adapter accepts what the search takes: 6 to 40
letters and digits.

## Notes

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

Set `CHUANGZHAN_TRACKING_NUMBER` (and `CHUANGZHAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/chuangzhan`.
