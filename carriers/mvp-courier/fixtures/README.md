# MVP Courier fixtures

Replies of the tracking page's `/events` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the number, and each status
  change's time, previous and new status codes and whether it is the shipment's or its route's.
- `not-found.json`: the platform's reply for `MVPZZ0000000001`, an invented number.
