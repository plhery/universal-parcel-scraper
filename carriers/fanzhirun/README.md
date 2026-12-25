# Fanzhirun International

Tracks shipments of Fanzhirun International (帆之润国际物流, 合肥帆之润国际物流有限公司, FZR), a Hefei forwarder. Its site, fzrexp.com, is built on rtb56's site builder and sends its tracking form to this tracker (the `OmsUrl` in its `admin/js/setting.js`).
Its tracker is its own tenant of the rtb56 platform at `fzr.rtb56.com`, which answers over plain HTTP only;
the request helpers are shared with [YYPOST](../yypost/README.md).

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `fzr.rtb56.com` over plain HTTP
   (`method=track`, `param` the JSON of the query, `key` the Base64 of that text's MD5 in
   hexadecimal), which answers JSONP with one entry per parcel and its scans, newest first. An
   unknown number gets `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The webservice needs no session, cookie, account or referring page. The tracking page can put a
slider in front of its own form; the webservice does not ask for it. Recognition asks the same
lookup.

## Notes

- The tenant answers an unknown number with the platform's own reply, and a found entry is read in the
  layout the platform's other tenants give. The status map holds the rows seen, the label and the first
  facility on a line within the United States; the shared wording rules stage the other scans they read,
  and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. The tracker
  may know other numbers than its waybills, so it asks any number of six to forty letters and digits with a digit.
- A scan keeps its wall clock. Some tenants of the platform state China's offset on scans abroad
  too, so this tenant's offsets are not trusted. The forwarder's own scan at its warehouse in the US
  ("Shipment Arrived at Facility") is on China's clock: on the warehouse's it would come after the
  lookup that found it. The delivering network's scans are on their place's clock. GOFO's hubs
  stand there by their code (`BWI.H`), which [GOFO's stations](../gofo/clock.ts) date.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- `signatory_name` is `signed_by` once the parcel is delivered. The merchant's reference and the
  proof of delivery are never read; places keep their postcodes.

## Limitations

- No delivery estimate, weight, service name or delivery carrier, and no instant but the warehouse scan's and those at GOFO's hubs.

## Numbers

`FZR`, two letters, ten digits and `YQ` select Fanzhirun International: its tracker answers that layout, which
other forwarders on this kind of platform use behind letters of their own. No public page shows one of its
numbers, so the corpus holds a synthetic one. Parcels under another number reach the carrier by an explicit
carrier or its name.

## Links

`track_query.aspx` on the tracker's host, with the number in `track_number`, reads as a Fanzhirun International
link. The page opens its empty search form whatever number the address names, so portal links open
that form over plain HTTP, and the weekly canary lists the carrier instead of probing it.

## Testing

Set `FANZHIRUN_TRACKING_NUMBER` (and `FANZHIRUN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/fanzhirun`.
