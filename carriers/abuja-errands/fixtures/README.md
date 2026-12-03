# AbujaErrands fixtures

Replies of `GET /api/v1/tracking/{number}`.

- `not-found.json`: the reply, with HTTP 404, for a well-formed number the tracker does not hold.
- `delivered.json`, `in-transit.json`: synthetic, in the shape the home page's script reads, with invented numbers,
  places, remarks and clocks. The second gives its times without a zone and lists its changes oldest first.
