# ASAP Couriers

ASAP Couriers is a courier in Aigaleo, Attica, Greece. Its site is asapcouriers.gr. pack-man.gr leads there, and its
tracker holds [Pack-Man](../pack-man/README.md)'s vouchers.

## How it works

1. `direct`: `GET https://asapcouriers.gr/tracking?number=<number>`, the tracking page, then
   `GET https://asapcouriers.gr/api/public/tracking-events.php?serial=<serial>` for the serial its shipment card
   names, the request the page's script makes. No cookie or token.
2. `retry`: the same once more when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only the page's own notice, "Δεν βρέθηκε αποστολή με αυτόν τον αριθμό.", is not found. A page with neither the
  notice nor a `#tracking-card` with its `data-serial` is an error.
- The events API answers `{ok: false}` both for a serial it does not know and when its last-mile system is down; the
  page then says the history could not be loaded, so the adapter reads it as an error, never as not found. An empty
  list is no history.
- Each event's `description`, else the script's Greek label for its `reason_code`, is the scan, staged by its wording
  and code. The tracker gives code 302, the script's failed delivery, to a scheduled delivery too, so 302 stages only
  by a wording [`statuses.json`](statuses.json) records.
- The events of the history the tracker keeps, `"source": "db"`, give `event_datetime` on UTC: the page renders them
  on Athens' clock, and Pack-Man's former voucher search shows the same scans at those Athens times. Another source's
  clock stays a wall clock, as no page shows one.
- A Pack-Man voucher is found only with the hyphen after its letter, which normalized numbers drop, so the adapter
  puts it back.
- Who took the parcel, the delivery address and the driver of the newest event past the collection are read. The
  cash on delivery and the card's summary, which the server renders, are not.
- The events reply does not repeat the number; the page's card names the serial asked.

## Limitations

- Only a Pack-Man voucher has been seen found; ASAP Couriers' own numbers are read the same way.
- No place, weight or expected delivery.

## Numbers

Its tracking page says a code is two Latin letters and eight digits, while its form gives ASAP, a date and a
three-digit count, joined by hyphens, as an example. No public page shows a whole ASAP Couriers number, so there is no
rule and detection never offers the carrier. The adapter takes 4 to 40 letters, digits and hyphens with a digit; the page
takes up to 10 numbers at a time, the adapter one.

## Links

The tracking page opens numbers from its `number` parameter.

## Testing

Set `ASAP_COURIERS_TRACKING_NUMBER` outside the repository for a found parcel (and `ASAP_COURIERS_UNKNOWN_NUMBER` to
replace the invented number) and run `npm run test:carriers:live -- carriers/asap-couriers`.
