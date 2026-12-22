# Sufan International Supply Chain

Tracks shipments of Sufan International Supply Chain (速帆国际供应链, SFGYL), a Shenzhen forwarder. The 查询物流 link on its site, sufan.icu, opens a copy of this tracker's page, whose share links point to `szsf.rtb56.com`. The site's other tracking page hands the number to a multi-carrier service that guesses the carrier, so it is not used.
Its tracker is its own tenant of the rtb56 platform at `szsf.rtb56.com`, which answers over plain HTTP only;
the request helpers are shared with [YYPOST](../yypost/README.md).

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `szsf.rtb56.com` over plain HTTP
   (`method=track`, `param` the JSON of the query, `key` the Base64 of that text's MD5 in
   hexadecimal), which answers JSONP with one entry per parcel and its scans, newest first. An
   unknown number gets `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The webservice needs no session, cookie, account or referring page. The tracking page can put a
slider in front of its own form; the webservice does not ask for it. Recognition asks the same
lookup.

## Notes

- No Sufan International Supply Chain parcel has been seen. The tenant answers an unknown number with the platform's own
  reply, and a found entry is read in the layout the platform's other tenants give. Its own
  wordings and codes have not been seen, so the status map holds none: the shared wording rules
  stage the scans they read, and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No
  number shape is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans abroad
  too, and this tenant's offsets have not been seen.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's reference and the proof of delivery are never read.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

`track_query.aspx` on the tracker's host, with the number in `track_number`, reads as a Sufan International Supply Chain
link. The page opens its empty search form whatever number the address names, so portal links open
that form over plain HTTP, and the weekly canary lists the carrier instead of probing it.

## Testing

Set `SUFAN_TRACKING_NUMBER` (and `SUFAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/sufan`.
