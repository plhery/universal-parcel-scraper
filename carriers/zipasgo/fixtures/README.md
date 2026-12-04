# ZipasGo fixtures

Replies of the tracking page's `/api/customer/tracking` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: each package's number, its
  partner carrier's number and link, and its events' description, date, place and carrier.
- `not-found.json`: the tracker's reply for `ZZ0000000001`, an invented number.
