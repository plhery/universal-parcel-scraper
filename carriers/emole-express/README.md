# Emole Express

Emole Express is a freight and express operator in Warsaw, Poland, with its own hub near Warsaw and
lines to Germany, Spain, Ukraine and the United Kingdom, and first and last-mile delivery for online
shops. Its site is emole-express.com.

## How it works

1. `direct`: `GET https://www.emole-express.com/api/tracking?number=<number>&locale=en`, the lookup its tracking
   page's script reads, in English, whose scans the shared wording rules read best.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is the parcel's status, numbered 1 to 6, its scans, each a wording, a place, a day and a time of day,
  and `to`, two lines of which the page shows the second as the current place. `to` is not read.
- A number the tracker holds nothing for gets HTTP 404 with code `NOT_FOUND`. Only that answer is not found. Another
  refusal is inconclusive, a redirect or an error status is a tracker out of service, HTTP 403 or a verification
  page is a challenge, and a reply that is not the expected JSON is a schema failure.

## Numbers

Its tracking page asks for a 10-digit shipment number. No public page shows a whole number, so there
is no rule.

## Notes

- The statuses are the parcel's, as the page names them: 1 Package Received, 2 In Transit, 3 Out for Delivery,
  4 Delivered, 5 Exception and 6 Returned. The status leads; the page shows any other as In Transit, so the newest
  scan the shared wording rules stage leads then.
- Scan times carry no zone and are kept as wall clocks in `local_time`: the lines cross several countries.
- The reply does not repeat the number, so it is bound to the number by the address; a number it names must be
  the one asked.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape the page's
  script reads; its day format is not known, so the parser reads a day year first or year last.

## Links

The tracking page opens a number from its `number` parameter and searches at once when `autoSearch`
is true.

## Testing

Set `EMOLE_EXPRESS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/emole-express`. The not-found check asks for a public DHL Express sample
unless `EMOLE_EXPRESS_UNKNOWN_NUMBER` names another number.
