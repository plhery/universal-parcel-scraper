# ASAP Couriers

ASAP Couriers is a courier in Aigaleo, Attica, Greece. Its site is asapcouriers.gr.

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
- Each event's `description`, else the script's Greek label for its `reason_code`, is the scan, staged by the code.
  `event_datetime` is read as Athens' wall clock without an offset.
- The recipient who signed, the delivery address, the cash on delivery and the driver's name are not read. Neither
  is the card's summary, which the server renders.
- The events reply does not repeat the number; the page's card names the serial asked.

## Limitations

- No ASAP Couriers parcel has been seen found: the card and the events are read as the tracking page's script reads
  them. The live check covers the page and its not-found answer.
- No place, weight or expected delivery.

## Numbers

Its tracking page says a code is two Latin letters and eight digits, while its form gives ASAP, a date and a
three-digit count, joined by hyphens, as an example. No public page shows a whole number, so there is no rule and
detection never offers the carrier. The adapter takes 4 to 40 letters, digits and hyphens with a digit; the page
takes up to 10 numbers at a time, the adapter one.

## Links

The tracking page opens numbers from its `number` parameter.

## Testing

Set `ASAP_COURIERS_TRACKING_NUMBER` outside the repository for a found parcel (and `ASAP_COURIERS_UNKNOWN_NUMBER` to
replace the invented number) and run `npm run test:carriers:live -- carriers/asap-couriers`.
