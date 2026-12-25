# Riders Express

Riders Express parcels are tracked on its own tracker.

Riders Express is a postal operator and courier in Warsaw, Poland, with a city service by bike,
scooter and van, its own regional branches and partners for the rest of Poland, and international
networks abroad. Its site is riders.com.pl.

## Numbers

No public page shows a Riders Express number or its layout, so there is no rule.

## How it works

The tracking page's script asks `riders.com.pl/getOrderStatus.php?id=<number>` without a session or
CAPTCHA and shows the fields it answers: the parcel's status, whom it was delivered to, the days and
times it was sent, picked up and delivered, and the order and parcel numbers. The adapter reads the
status and the three dates. A lookup that fails to reach the tracker or hangs gets one more try.

- Every field empty, with the courier system's empty date (the first day of year 1) in each date, is a
  number the system holds nothing for: not found. The page shows those empty fields and nothing else.
- A reply that gives the number back as neither the parcel's nor the order's is inconclusive, as is the
  script's bare `ERROR`. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.
- A reply for the number without a status or a date has no history yet.

## Notes

- The empty date prints as `01-01-0001 12:00`, midnight on a 12-hour clock without AM or PM, so a time
  could be either half of the day. The adapter keeps each milestone's day only, as a wall-clock day.
- The three dates become the milestones sent, picked up and delivered. The status's own words set the
  parcel's stage when the shared wording rules read them; otherwise the newest milestone does.
- The reply's `Dostarczono do` (delivered to) field has never been seen filled, so whether it names a person,
  a place or an address is not known, and it is not read. The order number is left out.
- No public number is known, so the found reply is synthetic, in the layout of the fields the script
  shows, and no rule offers Riders Express.

## Links

Its tracking page fills in the answer from a script and reads no number from its address, so no
address opens one item.

## Testing

Set `RIDERS_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/riders-express`. The not-found check asks an invented number,
or `RIDERS_EXPRESS_UNKNOWN_NUMBER` when set.
