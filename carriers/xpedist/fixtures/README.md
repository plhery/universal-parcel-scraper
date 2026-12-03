# Xpedist fixtures

Replies of the tracking page's `/api/awb/orderStatus` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the AWB, its status
  code, its steps' status codes, times and places, the package details and the sender and recipient objects.
- `not-found.json`: the tracker's HTTP 404 reply for `XPDZZZZ00001`, an invented AWB.
