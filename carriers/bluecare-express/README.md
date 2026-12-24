# Bluecare Express

Bluecare Express (Bluecare Express Ltd, [bluecare.express](https://www.bluecare.express/)) republishes
the tracking of parcels that sellers ship through other carriers, such as Amazon's own delivery
network, UPS or a postal service, under a reference of its own. Sellers send it the carrier's
tracking page, and its tracker shows that page's state and scans with the delivering carrier's
number, keeping the delivery address behind a PIN. Its parcels are delivered in the United Kingdom
and the United States.

## Retrieval

The tracker's form sends a `GET` to `https://www.bluecare.express/Tracking?trackingReference=<reference>`,
a server-rendered page modelled on Amazon's tracking page. The adapter reads it, with one retry when
the tracker cannot be reached. The page names the reference in its heading and in a script variable,
which bind the answer to the reference asked.

The reference is BCE, two letters, ten digits and YQ. The tracker uppercases what it is given and
answers anything else with its not-found notice, so the adapter refuses other shapes before a request.

Only the page's notice ("Unfortunately, we're unable to provide any information for this Parcel")
under a heading that names the reference is not found. A verification page is a challenge, and any
other page a schema error.

## Choices

- The progress bar's label ("Delivered", "Being Returned") names the state. Its plain "It's on the
  way" can sit over a newer delivery or return scan, so the newest scan's stage replaces it.
- The page dates its scans with a weekday, month and day and no year. The year is the latest whose
  calendar gives that weekday on that day, no later than the day after the lookup, and each older
  day falls no later than the newer one above it. The tracker keeps parcels for years; one older
  than the weekday's repeat would take the later year.
- The page says its times are local to each scan and names no zone, and the scans come from the
  United Kingdom, the United States and China, so clocks stay wall clocks (`localClocks`) rather
  than taking the firm's London clock.
- The newest scan's "Tracking #" is the delivering carrier's number, kept as
  `delivery_tracking_number` for `deliveryHandoff`. The carrier the page sometimes names beside it,
  such as "UPS 3 Day Select®", is the service.
- The delivery line, `[GB] TOWN, POSTCODE`, appears beside the progress bar and on the delivery scan.
  The one beside the progress bar is the recipient's address, as far as the page gives it; on the
  scan only the town and the country code are kept, and the country becomes `destination_country`.
  The PIN form is never used.
- The line under a delivered parcel's address says where it was left, and is the delivery note.
- A page with a state but no dated scans is a listed parcel (`NoHistoryError`).

## Limitations

- The scans are a copy the seller sends; they stop when the seller stops sending them.
- No estimated delivery date: the page's heading repeats the carrier's wording from when the copy
  was made, such as "Delivered today", and gives no year.

## Live test

`npm run test:carriers:live -- carriers/bluecare-express` tracks the first public sample in
`numbers.json`, or `BLUECARE_EXPRESS_TRACKING_NUMBER`, and an invented reference, or
`BLUECARE_EXPRESS_UNKNOWN_NUMBER`, as not found.
