# BQC Logistics

BQC Logistics parcels are tracked on its own tracker.

BQC Logistics (百千诚物流), based in Shenzhen, is an agent for express networks from Hong Kong and runs air and
sea lines with duties paid. Its site is 1001000.com.

## Numbers

Parcels sent through an express network carry that network's number. No public page shows one of its numbers, so
there is no rule.

## How it works

The tracking page posts the numbers as `queryCode` to `www.1001000.com/newwl/customerService/queryTracks` without
a session or CAPTCHA, and the service answers `code` 0 and a row per parcel it holds: the customer's order number,
BQC's number, the express network's number, the destination and the scans with their time, place and wording.
The adapter posts the number alone. A lookup that fails to reach the tracker or hangs gets one more try.

- An empty list is a number the service does not hold: not found.
- A row that names the number by BQC's, the network's or the order number is its answer; a row without scans has
  no history yet. Another `code`, or rows that do not name the number, are inconclusive. HTTP 429 is a rate
  limit, and another HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them.
- A time without an offset is kept as a wall clock, as the page shows it: scans come from Shenzhen and from the
  express network abroad.
- The express network's number is kept as the delivery tracking number, and the destination when it is a country
  code. The customer's order number is left out.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers BQC.
- The route stopped answering for some minutes after a few lookups in a row from one address.

## Links

Its tracker looks numbers up in place, so no address names one.

## Testing

Set `BQC_LOGISTICS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/bqc-logistics`. The not-found check asks an invented number, or
`BQC_LOGISTICS_UNKNOWN_NUMBER` when set.
