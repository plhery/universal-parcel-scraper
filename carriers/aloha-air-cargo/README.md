# Aloha Air Cargo

Aloha Air Cargo shipments are tracked on its own tracker, by air waybill.

Aloha Air Cargo, from Honolulu, flies freight between the Hawaiian islands and to the West Coast. It is not the
catalog's Aloha Freight. Its tracker runs on the WordPress theme that [Northern Air Cargo](../northern-air-cargo/README.md)'s
site also runs, so both read it through [`avantage.ts`](avantage.ts).

## Numbers

An air waybill is the prefix 687 and an eight-digit serial whose last digit is the first seven's remainder by
seven. The adapter takes it with or without the prefix and refuses another airline's. No public page shows a
waybill, so there is no rule.

## How it works

1. `direct`: one `POST https://www.alohaaircargo.com/wp-content/themes/avantage-aac/awb.php` with
   `s=&airwaybillnumber={waybill}`, as the tracking page's script sends it. It needs no cookie, key, CAPTCHA or
   browser.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The script asks the airline's cargo system and answers with the table the theme's `awb.xsl` renders from its
reply: the waybill, a row per status, then its creation, route, description and totals. It also logs the
system's reply to the browser console.

- A table that names no waybill and says "Invalid Air Waybill" is not found: the system answers a waybill it
  does not hold with its error P251, "AWB DOES NOT EXIST". When the logged reply carries anything but that
  error, it is inconclusive.
- A table that names the waybill and shows no status has no history yet.
- A table for another waybill is inconclusive. "Something went wrong", the script's own failure, and another
  HTTP answer are an unavailable tracker; HTTP 429 is a rate limit.

## Notes

- The stylesheet shows ten Cargo-IMP codes, each in its own wording ("booked at", "departed from … to …",
  "customer notified" and so on). The adapter reads the code back from the wording and stages it by
  [`statuses.json`](statuses.json); a wording it does not know is a changed tracker.
- A status's date and time are its station's wall clock, kept in `local_time`. No found reply is public, so the
  date's layout is unseen: the parser takes the layouts airline systems write (`DDMMMYY`, `DDMMMYYYY`, with or
  without hyphens or spaces, `DDMMM`, `YYYY-MM-DD`, `YYYYMMDD` and the US `MM/DD/YYYY`) and refuses any other.
  A date without a year is the latest such day up to the day after the read.
- Statuses run newest first by their clocks, those of one minute in the order a waybill passes them. A repeated
  row is kept once.
- A delivery at a station other than the waybill's destination is a step on the way. While part of the pieces
  is delivered, the latest other status leads.
- The gross weight, which the stylesheet writes in pounds, is read; the route, description and pieces are not.
- The found fixture is synthetic, rendered by the theme's stylesheet.

## Links

The tracker takes a waybill only from its form, so no address opens one shipment.

## Testing

Set `ALOHA_AIR_CARGO_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/aloha-air-cargo`. The not-found check asks a valid waybill the tracker
does not hold, or `ALOHA_AIR_CARGO_UNKNOWN_NUMBER` when set.
