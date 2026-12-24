# E-Pick

E-Pick parcels are tracked on its own tracker.

E-Pick is an Argentine last-mile courier for online shops. Its own fleet collects in Buenos Aires,
Córdoba and Rosario, and it delivers across the country, handing some parcels to other carriers.

## Numbers

Its tracker takes an operation number of five to thirty letters, digits and hyphens. No public page
shows an E-Pick number, so there is no rule.

## How it works

The tracking page asks `e-pick.com.ar/api/orders/tracking/<number>` without a session or CAPTCHA. The
adapter asks for the number the same way, upper case and without spaces, and reads the events: each
one's code and time. A lookup that fails to reach the tracker or hangs gets one more try.

- No events and the message "PAQUETE INEXISTENTE", "no such parcel", is a number the tracker does not
  hold: not found.
- No events and another message is a parcel without history yet.
- No events and no message is inconclusive. HTTP 429 is a rate limit, and another HTTP answer, a 404
  included, an unavailable tracker: the route answers every number with HTTP 200 and gives 404 only
  when the number is missing from the path.

## Notes

- An event is worded by the page's label for its code, with its short remark when it has one, and
  staged by its code. Collection and delivery address changes, pauses and a solved error are notices
  that keep the stage of the event before them.
- The page reads an event's time as an instant and shows it in Buenos Aires time. A time without an
  offset is kept as a wall clock.
- The reply does not repeat the number, so it cannot be checked against the one asked for.
- Who received a delivered parcel is read, and the delivery window while the parcel is on its way,
  when both its ends are instants. No reply has shown how a window is written, so one in another form
  is named as an estimate not read.
- The long remark, how the receiver is related to the recipient, the map point, and the carrier and
  number a parcel was handed to are not read.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers E-Pick.

## Links

`app.e-pick.com.ar/seguimiento?codigo=<number>` looks one number up, and the library reads the
number from that address and from the `code` and `c` parameters the page also reads.

## Testing

Set `E_PICK_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/e-pick`. The not-found check asks an invented number, or
`E_PICK_UNKNOWN_NUMBER` when set.
