# Tuodatong

Tracks shipments of Tuodatong (拓达通物流, Shenzhen Tuodatong International Logistics Service), a
Shenzhen cross-border forwarder with air and sea parcel lines from China. Its site is
tuodatong56.com.

## How it works

Tuodatong runs its own install of the Hualei (华磊) platform on `www.tuodatong56.com`. The adapter
is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's address and number shape:

1. `direct`: one GET to `/tms/selectTrack.htm?documentCode=<number>` over HTTPS, then,
   when the interface holds no row for the number, one POST of the same `documentCode` to
   `trackIndex.htm`, which settles not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A number given without its `CN` is asked with it. Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

The install also answers on plain HTTP port 8082; the adapter keeps to its HTTPS copy under
`/tms`, which answers the same.

## Notes

- A record holds Tuodatong's own rows, its line partner's and, on the line to Canada, Canada Post's.
  The status map lists them in the tracker's words, without the copy it writes after most of them
  ("Customs Cleared(中文:Customs Cleared)"); the shared wording rules read a row it does not list.
- The partners' data and Canada Post's new delivery date come as rows between the scans. They move
  nothing, so they keep the stage of the scan before them.
- Rows from abroad come on their place's clock, which the record does not name, so every row keeps
  its wall clock.
- A tracking number of another shape than Tuodatong's own is taken for the delivery carrier's, as
  on the platform's other tenants, and returned as the delivery tracking number without a carrier.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- A record names no delivery carrier and no number of its own for the last leg, even once it copies
  Canada Post's rows, so no line hands the parcel to one.
- No delivery estimate or weight.

## Numbers

Its tracking numbers read `TDT`, ten digits and `CN`, and its price list names its own lines
with the same `TDT` code. A provider names DHLink beside Tuodatong for one, so the rule is low
confidence and shared with [DHLink](../dhlink/README.md): recognition asks both. One given without
its `CN` suggests Tuodatong alone. No public number has been found, so the corpus holds synthetic
ones.

## Links

The tracker page opens a number from its `documentCode` parameter, with the `CN` put back on one
given without it.

## Testing

Set `TUODATONG_TRACKING_NUMBER` (and `TUODATONG_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/tuodatong`.
