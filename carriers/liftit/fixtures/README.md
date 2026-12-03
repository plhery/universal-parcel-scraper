# Liftit fixtures

Replies of the tracking page's `api.liftit.co/v1` calls.

- `delivered.json` and `returned.json`: the task lookup's replies for the two public samples in
  `numbers.json`, a delivered task and one with status 101, trimmed: the driver, vehicle, recipient's
  signature and name, delivery photos, drop-off point, the shop and its order numbers are removed.
- `not-found.json`: the task lookup's reply for `TZZ00000000000000000L`, an invented code.
- `order-not-found.json`: the order lookup's HTTP 422 reply for `OZZ00000000000000000L`, an invented code.
