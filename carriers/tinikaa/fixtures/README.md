# Tinikaa fixtures

Turbo-streams of `GET https://tinikaa.com/track/{reference}.data`, the tracking route's loader data.

- `not-found.data`: the reply, with HTTP 404, for a well-formed reference the site does not hold.
- `delivered.data`, `in-transit.data`: synthetic, in the shape the tracking page's script reads, with invented
  references, cities, notes and instants. The second writes its instants as turbo-stream dates.
