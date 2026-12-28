# QQGYL Supply Chain

Tracks shipments of QQGYL Supply Chain (义乌市启启供应链管理有限公司), a Yiwu supply chain firm. Its site, qqgylexpress.com, links the tracker's sign-in and register pages.
Its tracker is a tenant of the rtb56 platform at `hzyt.rtb56.com`, which answers over plain HTTP only;
the request helpers are shared with [YYPOST](../yypost/README.md).

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `hzyt.rtb56.com` over plain HTTP
   (`method=track`, `param` the JSON of the query, `key` the Base64 of that text's MD5 in
   hexadecimal), which answers JSONP with one entry per parcel and its scans, newest first. An
   unknown number gets `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The webservice needs no session, cookie, account or referring page. The tracking page can put a
slider in front of its own form; the webservice does not ask for it. Recognition asks the same
lookup.

## Notes

- The tenant answers an unknown number with the platform's own reply, and a found entry has the layout
  of the platform's other tenants. The status map holds QQGYL's warehouse rows, its export line's and the
  delivering carrier's; the shared wording rules stage the other scans they read, and the rest keep no stage.
  Scans carry no codes.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. The tracker
  may know other numbers than its waybills, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock: the tracker states China's offset on every scan, also on those
  abroad.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's reference and the proof of delivery are never read.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

`QQGYL` and ten digits select QQGYL Supply Chain: the prefix is the firm's own name, and its tracker
answers that layout. No public page shows one of its numbers, so the corpus holds a synthetic one.
Parcels under another number reach the carrier by an explicit carrier or its name.

## Links

`track_query.aspx` on the tracker's host, with the number in `track_number`, reads as a QQGYL Supply Chain
link. The page opens its empty search form whatever number the address names, so portal links open
that form over plain HTTP, and the weekly canary lists the carrier instead of probing it.

## Testing

Set `QQGYL_SUPPLY_CHAIN_TRACKING_NUMBER` (and `QQGYL_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/qqgyl-supply-chain`.
