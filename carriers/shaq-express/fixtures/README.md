# ShaQ Express fixtures

Replies of the package page's `iam.shaqexpress.com/v2/en/tracking/<number>` lookup.

- `found.json`: synthetic, in the shape the package page's script reads, with an invented number, shop,
  customer, address, rider, steps and times.
- `not-found.json`: the HTTP 400 reply for a number the tracker does not hold.
