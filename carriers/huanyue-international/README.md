# Huanyue International

Tracks shipments of Huanyue International (义乌市环越国际货运代理有限公司, 环越国际), a Yiwu forwarder of
lines abroad. Its site hyfba.cn is the rtb56 platform's company site, and its parcel search asks the company's
tenant of the platform at `ywhygj.rtb56.com`, whose webservice this adapter asks.

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `ywhygj.rtb56.com` over HTTPS (`method=track`,
   `param` the JSON of the query, `key` the Base64 of that text's MD5 in hexadecimal), which answers JSONP with
   one entry per parcel and its scans, newest first. An unknown number gets `success` 0 and "No query to track
   information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The request and the reply's checks are the platform's, in [`rtb56.ts`](../yypost/rtb56.ts). The webservice
needs no session, cookie, account or referring page. Recognition asks the same lookup.

## Notes

- No Huanyue International parcel has been seen. The tenant answers an unknown number with the platform's own
  reply, and a found entry is read in the layout the platform's other tenants give. Its own wordings and codes
  have not been seen, so the status map holds none: the shared wording rules stage the scans they read, and the
  rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No number shape
  is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans abroad too, and
  this tenant's offsets have not been seen.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The merchant's
  reference and the proof of delivery are never read.
- hyfba.cn answers over plain HTTP only, so the portal opens the tenant's own tracking page, which answers over
  HTTPS.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The site's `search_order.aspx?trackNumber=` opens one number, and `track_query.aspx` on the tenant's host, with
the number in `track_number`, reads as a Huanyue International link. The tenant's page opens its empty search
form whatever number the address names, so portal links open that form.

## Testing

Set `HUANYUE_TRACKING_NUMBER` (and `HUANYUE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/huanyue-international`.
