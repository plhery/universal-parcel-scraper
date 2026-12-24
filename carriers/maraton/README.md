# Maraton

Maraton parcels are tracked on its own tracker.

Maraton is a courier in Poznań, Poland, delivering within the city by bike, motorbike and car,
sending parcels by train conductors, and carrying national and foreign parcels through partners. Its
site is maraton.poznan.pl.

## Numbers

No public page shows a Maraton number or its layout, so there is no rule.

## How it works

The adapter posts the number as `paczki` to Maraton's older tracking form,
`crmsys.maraton.poznan.pl/tracking`, without a session or CAPTCHA. It answers a table with a row per
number: the day and time the parcel was sent and delivered, the recipient and the status. The adapter
reads the number's row. A lookup that fails to reach the tracker or hangs gets one more try.

- A row whose status is "Błędny kod", "wrong code", with its other cells empty, is a number Maraton does
  not know: not found.
- A table without the number's row is inconclusive, as is the form coming back without a table. HTTP
  429 is a rate limit, and another HTTP answer an unavailable tracker.
- A row with neither a date nor a status has no history yet.

## Notes

- The site's own tracker at `maraton.poznan.pl/tracking` reads the same system but puts its answer in
  the page around a heading; the older form answers in one plain table, so the adapter uses it.
- The two dates become the milestones sent and delivered, kept as Poznań wall clocks. The status's own
  words set the parcel's stage when the shared wording rules read them; otherwise the newest milestone
  does. An empty cell or the database's zero date is no milestone.
- The recipient column (Odbiorca) gives the recipient's name.
- No public number is known, so the found reply is synthetic, in the layout of the table, and no rule
  offers Maraton.

## Links

Its tracking page takes numbers only through a form that posts them, so no address opens one item.

## Testing

Set `MARATON_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/maraton`. The not-found check asks an invented number, or
`MARATON_UNKNOWN_NUMBER` when set.
