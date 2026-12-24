# International Bridge

International Bridge, Inc. is a small-parcel shipper for online sellers in Provo, Utah. It ships
parcels to Hawaii, Alaska, Puerto Rico, Guam, the US Virgin Islands and other countries under its
own tracking numbers and hands the last mile to USPS and partner carriers. ParcelPool was its
domestic delivery brand. Its site is myib.com. A provider also reports it as "MyIB International
Bridge", which is kept as an alias. Tracked through MyIB, its tracking page.

## How it works

1. `direct`: one request, as the tracking page's script makes it. It needs no account, cookie or
   browser. `GET https://tracking.myib.com/api/tracking/events?reference={number}`. The JSON reply
   is a list with one entry per number: the number as it was asked, `success` and, when found, the
   parcel's events, oldest first, and its estimated delivery.
2. `retry`: the request once more after a network failure or timeout. The first try gets half of
   the budget.

- An unknown number's entry has `success: false` and the message "Package not found.". That is
  not found. Another message is inconclusive.
- A found entry without events is listed without history.
- The entry's `packageReference` must be the whole number asked, ignoring case. An entry for
  another number, or several found entries, is inconclusive.
- A 400 with the route's JSON refusal is inconclusive. A 429 is a rate limit. A redirect, another
  HTTP error or a web page in place of the JSON is an unavailable service.
- No detection rule offers International Bridge numbers, so recognition only confirms a number a
  caller names.

## Notes

- The number is sent as typed, without spaces: the tracker also takes merchants' order numbers,
  which may keep their case.
- Each event has a status name and a numeric id the page does not explain, so the name stages
  it. The names come from the page's translations; names USPS also uses keep the stage USPS's map
  gives them. A delivery to the agent that delivers abroad is a hand-over, though the page shows
  it as delivered.
- The page puts two statuses at one time in order by their ids, cuts the history after its last
  final status and drops an early delivery a later final status replaces. The adapter does the
  same.
- Each event has a UTC clock and the facility's local clock. The time is the UTC instant, shown
  at the facility's offset when the two clocks differ by a whole offset.
- The estimate is the day of `edd` as written. The page drops it once the latest status stops
  the clock, such as a delivery, a notice left or a hand-over to USPS, and so does the adapter.
- The comment under the delivery, which can say where the parcel was left or who took it, is the
  delivery note. The current tracking code is handed over when it is a USPS number. The contact
  facility the page shows is not read.
- The found fixture is synthetic, built from the fields the page's script reads.

## Numbers

Its tracking numbers have no published layout, and no public page shows one, so there is no rule.
The tracker also takes merchants' order numbers, which need not be unique. The adapter accepts 4
to 40 letters, digits and hyphens with at least one digit.

## Links

`tracking.myib.com/?trackingnumber=<number>` opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/international-bridge`, with
`INTERNATIONAL_BRIDGE_TRACKING_NUMBER` and optionally `INTERNATIONAL_BRIDGE_UNKNOWN_NUMBER` set
outside the repository.
