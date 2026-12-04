# Spectran

Tracks Spectran's LTL and truckload shipments by PRO number.

Spectran is an Elk Grove Village, Illinois carrier serving the Chicago area and the Midwest. Its site is
shipspectran.com, whose tracking link opens tracking.shipspectran.com.

## How it works

The tracking page's "Track a shipment" box needs no sign-in. Its script asks an open JSON lookup, and
the adapter asks it the same way:

1. `direct`: one GET of `tracking.shipspectran.com/api/track?ref=<number>` with the page's
   `X-Requested-With` header.
2. `retry`: the same request once more when the first fails to reach the tracker or hangs.

The reply lists rows. No row is the page's "No shipment found" and reads as not found. A row is read only
when its `proNbr` is the requested number; a BOL number or another shipment's row is not read. A redirect,
an HTML page, a rate limit or a broken reply never reads as not found.

## Notes

- The guest lookup gives only what the page shows: the status, the pickup date, the service, the scheduled
  or actual delivery, and the origin and destination cities. The adapter builds a pickup row and, once
  delivered, a delivery row from them; there are no scans in between, so the answer is marked summary only.
- The page reads database times without converting them, so every time keeps its wall clock. A midnight
  time is a date alone, as the page shows it.
- `no_pod` ("No POD on file") keeps no stage: the page asks the customer to call for the status.
- No Spectran shipment has been seen; the found layout is the one the page's script reads, and the
  fixture for it is invented.

## Limitations

- BOL lookups are not read, because the row names only the PRO number.
- Consignee details, pieces, weight and proof of delivery need a customer sign-in.

## Numbers

No public page shows one of its PRO numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's
carrier name.

## Links

The tracking page opens a lookup from its `track` parameter.

## Testing

Set `SPECTRAN_TRACKING_NUMBER` (and `SPECTRAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/spectran`.
