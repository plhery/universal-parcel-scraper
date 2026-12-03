# SolitAir

SolitAir Express Air Cargo is a Dubai cargo airline. Its flight tracker, on flighttracker.solitairholding.com, runs
on Awery's cargo platform and tracks the air waybills it carries.

## How it works

1. `direct`: one `POST https://flighttracker.solitairholding.com/api/` with `{"code": "<prefix>-<serial>"}`, as the
   tracker's search sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- An unknown waybill is a 400 whose message says there are no tracking results: only that is not found. Any other
  failure is inconclusive, and so is an entry for another waybill.
- The page draws each entry's rows under "Show details": a UTC time, the airport's local time, a status, the airport
  and the details. A row keeps both clocks; a UTC time written without an offset is read as UTC, as the page labels
  it. The status and the details make the row's text.
- The page calls a waybill delivered when its delivery is confirmed, and so does the adapter. Otherwise rows take the
  shared wording rules.
- The tracker's older `/v2/<waybill>` page asks `GET /api/tracking/<waybill>`, which the service no longer routes.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and its time format
  is not seen. The live check covers the route and its not-found answer.
- Flights, their planned times, pieces, weight, origin and destination are not read. No delivery estimate.

## Numbers

The tracker takes an air waybill: a three-digit airline prefix and an eight-digit serial ending in its mod-7 check
digit. Every airline's waybills share that shape and no public page shows one SolitAir carried, so detection never
offers the carrier: waybills reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracker looks up the waybill in its address's fragment, `/#<waybill>`, and writes it there after a search. A
`/v2/<waybill>` link also names SolitAir.

## Testing

Set `SOLITAIR_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/solitair`. The not-found check asks an invented waybill, or
`SOLITAIR_UNKNOWN_NUMBER` when set.
