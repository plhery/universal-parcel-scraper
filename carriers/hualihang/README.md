# Hualihang Supply Chain

Hualihang (深圳市华利航供应链有限公司, HLH) is a Shenzhen forwarder with a Hong Kong warehouse,
selling dedicated lines to Europe, the Middle East and Southeast Asia alongside DHL and UPS
express. Its site hlhex.com.cn sends customers to its tenant `hlh` on the ITDIDA platform, whose
guest lookup tracks the parcels.

## How it works

1. `direct`: one `GET https://hlh.itdida.com/itdida-api/queryTracks?no={number}`, the lookup
   behind the platform's tracking page. It needs no cookie, token or browser.
2. `retry`: one more request when the first fails to reach the site or hangs.

The request, the not-found answer (`单号不存在`), the "too busy" rate limit and the reply's checks
are the platform's, in [`itdida.ts`](../whwdt/itdida.ts). Hualihang publishes no number layout,
so the adapter accepts what the lookup takes: 6 to 40 letters and digits.

## Notes

- The waybill names the destination country and, once the parcel is handed on, the onward
  carrier's number, which the result gives as the delivery tracking number. The customer's
  reference is not kept.
- Rows carry a wall clock with the zone field blank, so they keep `local_time` and a consumer
  dates them.
- Rows are staged by the shared wording rules, which read the onward carriers' scans. A row they
  do not read has no stage.

## Limitations

- The found reply is read as the platform's layout, which other tenants show: no Hualihang parcel
  has been seen found, and its own wordings have not been seen. The live check covers the
  endpoint and its not-found answer.
- The result names no delivery carrier, only its number.
- No delivery estimate or weight.

## Numbers

No public page shows a Hualihang number, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The tests
use made-up numbers.

## Links

The platform's tracking page takes the number in its form, so no address opens one parcel.

## Testing

`HUALIHANG_TRACKING_NUMBER=… HUALIHANG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/hualihang`
