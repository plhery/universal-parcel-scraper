# Lezhong Logistics

Tracks shipments of Lezhong Logistics (乐众物流, 浙江乐众物流科技有限公司), a Zhejiang logistics
company. Its tracking page on `www.lzfba.cn` is a tenant of the rtb56 platform whose order system
is `www.lelefba.cn`; the request helpers are shared with [YYPOST](../yypost/README.md). Only
`www.lzfba.cn` answers; the bare domain does not.

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `www.lelefba.cn` over HTTPS
   (`method=track`, `param` the JSON of the query, `key` the Base64 of that text's MD5 in
   hexadecimal), which answers JSONP with one entry per parcel and its scans, newest first. An
   unknown number gets `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The tracking page's settings name `www.lelefba.cn` as its order system, and its script asks this
lookup. It needs no session, cookie, account or referring page. Recognition asks the same lookup.

## Notes

- No Lezhong parcel has been seen. The tenant answers an unknown number with the platform's own
  reply, and a found entry is read in the layout the platform's other tenants give. Lezhong's own
  wordings and codes have not been seen, so the status map holds none: the shared wording rules
  stage the scans they read, and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No
  number shape is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans
  abroad too, and Lezhong's offsets have not been seen.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's reference and the proof of delivery are never read.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

No public page shows a Lezhong number, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The tracking page reads numbers from its `c` parameter and searches on load.

## Testing

Set `LEZHONG_TRACKING_NUMBER` (and `LEZHONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/lezhong`.
