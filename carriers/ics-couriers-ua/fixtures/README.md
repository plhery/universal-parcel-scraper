# ICS Couriers fixtures

Replies of the tracking page's call to PSP-Express's `api/ics-couriers/shipment/{number}`.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the statuses' time, wording,
  country and subdivision.
- `not-found.json`: the tracker's HTTP 404 reply for `ICSZZ00000000017`, an invented number.
