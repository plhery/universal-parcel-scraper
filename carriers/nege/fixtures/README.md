# SST Express fixtures

Replies of the tracking page's `api/tracking` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the number, the recipient's
  country, the delivery terminal and each milestone's flag and time.
- `not-found.json`: the tracker's HTTP 404 reply for `ZZ00000001`, an invented number.
