# Northern Air Cargo

Northern Air Cargo shipments are tracked on its own tracker, by air waybill.

Northern Air Cargo, from Anchorage, flies freight across Alaska and to the lower 48 states. Its site runs the
WordPress theme of [Aloha Air Cargo](../aloha-air-cargo/README.md)'s, with the same script and stylesheet, so
the request, the reading of the table and its answers are in [`avantage.ts`](../aloha-air-cargo/avantage.ts).

## Numbers

An air waybill is the prefix 345 and an eight-digit serial whose last digit is the first seven's remainder by
seven. The adapter takes it with or without the prefix and refuses another airline's. No public page shows a
waybill, so there is no rule.

## How it works

1. `direct`: one `POST https://www.nac.aero/wp-content/themes/avantage-nac/awb.php` with
   `s=&airwaybillnumber={waybill}`, as the tracking page's script sends it. It needs no cookie, key, CAPTCHA or
   browser.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The script answers with the table the theme's `awb.xsl` renders from the airline cargo system's reply: the
waybill, a row per status, then its creation, route, description and totals.

- A table that names no waybill and says "Invalid Air Waybill" is not found. The stylesheet names the waybill
  whenever the system returns it, with or without statuses. Unlike Aloha Air Cargo's, this script does not log
  the system's reply, but there the same table carries only the error P251, "AWB DOES NOT EXIST", for every
  unknown or malformed waybill, and the script's own failures answer "Something went wrong" instead.
- A table that names the waybill and shows no status has no history yet.
- A table for another waybill is inconclusive. "Something went wrong" and another HTTP answer are an
  unavailable tracker; HTTP 429 is a rate limit.

## Notes

- Statuses are read, staged by [`statuses.json`](statuses.json), dated and ordered as for Aloha Air Cargo, at
  their station's wall clock in `local_time`.
- A delivery at a station other than the waybill's destination is a step on the way. While part of the pieces
  is delivered, the latest other status leads.
- The gross weight, which the stylesheet writes in pounds, is read; the route, description and pieces are not.
- The found fixture is synthetic, rendered by the theme's stylesheet.

## Links

The tracker takes a waybill only from its form, so no address opens one shipment.

## Testing

Set `NORTHERN_AIR_CARGO_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/northern-air-cargo`. The not-found check asks a valid waybill the
tracker does not hold, or `NORTHERN_AIR_CARGO_UNKNOWN_NUMBER` when set.
