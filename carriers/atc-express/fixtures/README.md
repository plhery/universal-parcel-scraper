# ATC Express fixtures

Replies of the search page's `api/tracking/find/{number}` call.

- `found.json`: synthetic, in the layout of the fields the search page's order card reads: the order and tracking
  numbers, the order's status, the route's scans with their time, place, code and wording, the shop, the
  address, and the goods, whose names and price the adapter drops.
- `not-found.json`: the tracker's HTTP 404 reply for `ZZ99000000000017`, an invented number.
