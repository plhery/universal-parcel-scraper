# Janani Express

Janani Express parcels use enabled universal providers. There is no dedicated adapter.

Janani Express is a Bangladeshi courier and parcel service.

## Numbers

Its tracker takes a CN number with the year it was booked. No public page shows a Janani Express
number, so there is no rule.

## Why there is no adapter

No public number is known to check its tracker's replies against. The tracking page asks
`jananiexpress.com/api/parcel_booking/search_by_cn_public?cnNumber=<number>&bookingYear=<year>`
without a key, and an unknown number gets a 404 naming it not found. The page draws the history's
rows in a fixed Booking, Shipped, Reached and Delivered order, so a parcel's reply is needed to learn
how its rows and times read.

## Links

`jananiexpress.com/tracking?cn=<number>` looks one number up, and the library reads the number from
that address. A parcel booked in an earlier year needs its year chosen on the page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
