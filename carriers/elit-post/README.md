# Elit Post

Elit Post parcels are tracked on its own tracker.

Elit Post carries parcels and cargo from Israel to Moldova, Romania, Ukraine, the rest of Europe
and the CIS, with couriers who collect across Israel and deliver to the door. Moldova's postal
register lists an ELIT POST SRL in Chișinău; the site names the brand alone.

## Numbers

Its tracking page takes the waybill number. No public page shows a whole number or its layout, so
there is no rule. The adapter takes 5 to 40 letters, digits and hyphens, with a digit.

## How it works

The tracking page asks `elitpost.com/api/public/tracking/<number>` by GET, without a session, token or
CAPTCHA, and the service asks the system that holds the shipment. The adapter asks the same address and
reads the reply's status log: each entry's status key and time. A lookup that fails to reach the tracker
or hangs gets one more try.

- HTTP 404 with the `box_not_found` code is a number the tracker does not hold: not found.
- A reply with an empty log has no history yet.
- A reply for another number, or a 200 reply with an error code, is inconclusive. The service's own
  failures (`tracking_unavailable`, `upstream_error` and the like), other HTTP answers and redirects are
  an unavailable tracker, and HTTP 429 its limit of twenty requests a minute.

## Notes

- The status keys are staged by the page's list of them. The first five come before the pickup, so the
  "client" of `in_transit_to_client` and `with_client` is the sender in Israel: they say registered, not
  a delivery round. A key the page does not know is shown as it comes and staged by its words.
- The page shows one incident, a ship's sinking that damaged the parcel. It sets the parcel's stage to an
  exception, with the page's notice as its status, unless the parcel has since been delivered.
- A time with an offset is an instant; one without is kept as a wall clock. An entry without a time is
  shown undated by the page and left out.
- The reply's `system` names the system behind the service, which the page does not show; it is not read.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers Elit Post.

## Links

The tracking page reads numbers only from its form, so no address opens one shipment.

## Testing

Set `ELIT_POST_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/elit-post`. The not-found check asks an invented number, or
`ELIT_POST_UNKNOWN_NUMBER` when set.
