# EC Express Courier Network fixtures

Replies of the tracking page's backend, `backend.ecnetwork.co.uk/api/order/track/<number>`.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the order's
  number, status, expected delivery, reached events, sender, recipient, proof of delivery and map,
  and its events' code, time, reason, place and additional information.
- `not-found.json`: the HTTP 404 reply for `ECN0000000001`, an invented number.
