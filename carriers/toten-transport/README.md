# Toten Transport

Toten Transport shipments are tracked on its own tracker.

Toten Transport is a Norwegian carrier based in Raufoss, with branches including Oslo and
Brumunddal, for groupage, part loads, express, forwarding and warehousing.

## Numbers

The tracker takes a GSIN, which starts with 70, or an SSCC, which starts with 00 or 37. Other
carriers use both GS1 identifiers too, so there is no rule.

## How it works

The tracking page's script reads the shipment as JSON from `sporing.toten-transport.no/api.php`, with
`type=gsin` or `type=sscc` and the number, without a session or CAPTCHA. The adapter sends the number as the
page does: a number starting with 401 or 70 is a GSIN, without the 401 before 70, and one starting with 00 or
37 an SSCC, with 00 before a bare 37. It reads the scans' wording, code, date and time. A lookup that fails to
reach the tracker or hangs gets one more try.

- HTTP 404 with `success` false and the error "Ingen forsendelse funnet med dette sendingsnummer" (or
  "kollinummer") is a number the tracker does not hold: not found. The page words it "Oisann, her fant vi
  ingenting".
- A shipment without scans has no history yet.
- Another error from the tracker is inconclusive. HTTP 429 is a rate limit, and another HTTP answer, the
  host's own 403 and 404 pages included, an unavailable tracker.

## Notes

- The page labels a status by the first of its phrases the status contains, such as "Delivery completed" or
  "Cargo collected", and translates other wording word for word. `statuses.json` keeps those phrases in the
  page's order with their stages; other wording goes to the shared rules.
- A status can end with its leg (`#A` for the pickup, `#L` for the delivery), a user login, or a place or
  firm name in capitals. The adapter drops them as the page does, and drops a pickup scan dated after a proof
  of delivery, as the page does.
- The reply does not repeat the number, so it cannot be checked against the one asked.
- Scan dates and times come without a zone and are kept as wall clocks.
- The page's "Til" (to) town and postcode are the recipient's address. Its "Fra" (from) town and postcode,
  the sender's, stay out of the result.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers Toten Transport.

## Links

`sporing.toten-transport.no/?gsin=<number>` opens one shipment. The page tells an SSCC from a GSIN
by its prefix, so the same link serves both.

## Testing

Set `TOTEN_TRANSPORT_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/toten-transport`. The not-found check asks an invented number, or
`TOTEN_TRANSPORT_UNKNOWN_NUMBER` when set.
