# YWD

YWD (易网达) runs dedicated air lines for online sellers from Shanghai to Europe, North America,
Australia, Brazil and Japan, where local partners deliver the parcels. Tracked through its tenant
of the rtb56 tracking platform.

## How it works

1. `direct`: one `GET http://lhq.rtb56.com/webservice/Service.ashx` with `method=track` and the
   number, signed as the platform's pages sign it. It needs no cookie, token, account or browser.
   [`../yypost/rtb56.ts`](../yypost/rtb56.ts) builds the request and reads the reply.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- The tracking page on yiwangda.cn, `/track.html?c={number}`, names the tenant in its settings. The
  site and the tenant answer only plain HTTP, and portal links open the site's page over plain HTTP.
- A number with no waybill is HTTP 200 with `"success":0` and "No query to track information", which
  is not found. Any other message is inconclusive, and a 404 or a redirect is a moved route.
- Only the entry whose `server_hawbcode` is the whole number asked is read; the merchant's reference
  never is.

## Notes

- The French partner's scans can come twice, on the destination's clock and again on China's: the
  copy a clock difference later is dropped.
- Every row states `+08:00`, the rows at the destination too, so rows keep their wall clocks and
  the result keeps the tracker's order.
- The first scans carry a code (`IR`, `AF`, `DF`), and so does the last mile's round (`OD`); the
  others come in English without one. Both are mapped in [`statuses.json`](statuses.json) where the
  shared wording rules miss them.
- `channel_hawbcode` is kept as the onward number once the line gives one, else the number a
  `Last Mile Tracking Number:` row gives. Who signed is `signed_by` once the parcel is delivered.
  The merchant's reference is not kept.

## Limitations

- No delivery estimate or weight.
- The delivering partner is not named, so an onward number comes without a carrier unless it is SwiftX's own shape.

## Numbers

Waybills are YT, fourteen digits and YT. Other tenants of the shared platform could print the
same layout, so the rule is low confidence and recognition asks YWD's tracker, which answers a
number with no waybill as not found. Waybills of YWD, twelve digits and HQ carry YWD's own
letters, so that rule is high confidence. The letters of DW, twelve digits and CN do not name
YWD, so that rule is low confidence and its tracker decides. 17TRACK names the carrier ESM. The
samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`YWD_TRACKING_NUMBER=… YWD_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ywd`
