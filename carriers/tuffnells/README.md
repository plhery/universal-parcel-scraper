# Tuffnells

Tuffnells parcels are tracked on its own tracker.

Tuffnells, a trading name of TF Trading Limited, collects and delivers bulky, heavy and awkward
parcels for UK businesses. It is a separate company from Tuffnells Parcels Express, which went
into administration, and its tracker does not serve that company's numbers.

## Numbers

Its tracker's example is `TN` and ten digits, and it also takes a booking reference. No public
page shows a number, so there is no rule.

## How it works

The tracking page posts `{trackingNumber}` to its Supabase function
`okslyuuaitthxhpzgyiz.supabase.co/functions/v1/track`, with the project's public anon key, which the
site's script gives every visitor, as `apikey` and bearer token. There is no session or CAPTCHA.
The adapter posts the number the same way and reads the consignment's status and its scans' times,
statuses, wording, places and reasons. A lookup that fails to reach the tracker or hangs gets one
more try.

- HTTP 404 with an error that names the number, "We can't find a booked consignment …", is not
  found.
- A consignment without scans has no history yet.
- A 404 for another number, a reply for another consignment and HTTP 400 are inconclusive. A
  browser check, or an error that asks for one, is a challenge. HTTP 429 is a rate limit, and
  another HTTP answer, a 401 for the key among them, an unavailable tracker.

## Notes

- Scans and the consignment share one status vocabulary. The tracking page's names for it are
  recorded in `statuses.json` and stage both; the consignment's status sets the current stage. A
  scan is described by its own words, else by the page's name for its status, followed by the
  reason the page names, such as no answer at the door.
- Scan times carry their offset; one without is an unreadable reply.
- The expected delivery is the planned delivery window's day with its hours, else the last day of
  the delivery window, while the parcel is still on its way.
- The page's header gives the service and the town with its postcode district, its driver card the
  first name of the driver of a parcel out for delivery, and its proof of delivery who signed or
  that the parcel was left safe, with the reason.
- A booking reference opens the consignment under its own `TN` number, which the result gives as
  its canonical number. A `TN` number answered with another number is inconclusive.
- When another network delivers the parcel, the page links its tracking. A link the catalog's link
  rules read names that carrier and its number for the hand-off.
- Photos, the signature's picture, coordinates and the journey's hubs are not read.
- The anon key in the adapter is the one in the site's script. When the project rotates it, the
  gateway answers 401 and lookups fail as an unavailable tracker until the adapter carries the new
  key from `www.tuffnells.co.uk/assets/index-*.js`.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Tuffnells.

## Links

`tuffnells.co.uk/track/<number>` opens one parcel, and the library reads the number from that
address.

## Testing

Set `TUFFNELLS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/tuffnells`. The not-found check asks an invented number, or
`TUFFNELLS_UNKNOWN_NUMBER` when set.
