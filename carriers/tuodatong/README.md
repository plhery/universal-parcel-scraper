# Tuodatong

Tracks shipments of Tuodatong (拓达通物流, Shenzhen Tuodatong International Logistics Service), a
Shenzhen cross-border forwarder with air and sea parcel lines from China. Its site is
tuodatong56.com.

## How it works

Tuodatong runs its own install of the Hualei (华磊) platform on `www.tuodatong56.com`. The adapter
is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's address and number shape:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on plain HTTP port 8082, then,
   when the interface holds no row for the number, one POST of the same `documentCode` to
   `trackIndex.htm`, which settles not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

The HTTPS copy of the tracker sits under a `/tms` base path, which the shared reader's origin
cannot carry, and port 8082 does not speak TLS, so the number travels in the clear.

## Notes

- No Tuodatong parcel has been seen. The install answers an unknown number with the platform's own
  no-row reply and bare echo page, which the shared reader reads unchanged; a found record is read
  in the layout the platform's other tenants give. Tuodatong's own wordings have not been seen, so
  the status map holds none: the shared wording rules stage the rows they read, and the rest keep
  no stage.
- Rows from abroad can come on their country's clocks, which the record does not name, so every
  row keeps its wall clock.
- A tracking number of another shape than Tuodatong's own is taken for the delivery carrier's, as
  on the platform's other tenants, and returned as the delivery tracking number without a carrier.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- No record has named a delivery carrier yet, so no line hands the parcel to one.
- No delivery estimate or weight.

## Numbers

Its tracking numbers read `TDT`, ten digits and `CN`, and its price list names its own lines
with the same `TDT` code. ParcelsApp names DHLink beside Tuodatong for one, so the rule is low
confidence and shared with [DHLink](../dhlink/README.md), the carrier recognition asks about it.
No public number has been found, so the corpus holds a synthetic one.

## Links

The tracker page opens a number from its `documentCode` parameter.

## Testing

Set `TUODATONG_TRACKING_NUMBER` (and `TUODATONG_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/tuodatong`.
