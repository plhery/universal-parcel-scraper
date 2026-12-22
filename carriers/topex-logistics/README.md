# Topex Logistics

Tracks shipments of Topex Logistics (迅派物流, Shenzhen Xunpai Logistics Technology), which ships
from China to Brazil, where it runs a warehouse and pickup point for marketplaces. Its site is
topex.group. TOPEX in the United Arab Emirates is a different company, so the bare name is not an
alias. Its tracker is its own tenant of the rtb56 platform at `tms.topex.group`, which answers over
plain HTTP only; the request helpers are shared with [YYPOST](../yypost/README.md).

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `tms.topex.group` over plain HTTP
   (`method=track`, `param` the JSON of the query, `key` the Base64 of that text's MD5 in
   hexadecimal), which answers JSONP with one entry per parcel and its scans, newest first. An
   unknown number gets `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The webservice needs no session, cookie, account or referring page. The tracking page can put a
slider in front of its own form; the webservice does not ask for it. Recognition asks the same
lookup.

## Notes

- No Topex Logistics parcel has been seen. The tenant answers an unknown number with the platform's
  own reply, and a found entry is read in the layout the platform's other tenants give. Topex
  Logistics's own wordings and codes have not been seen, so the status map holds none: the shared
  wording rules stage the scans they read, and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No
  number shape is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans abroad
  too, and Topex Logistics's offsets have not been seen.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's reference and the proof of delivery are never read.

- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The tracker's `track_query.aspx?track_number=` opens one number.

## Testing

Set `TOPEX_LOGISTICS_TRACKING_NUMBER` (and `TOPEX_LOGISTICS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/topex-logistics`.