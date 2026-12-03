# Crane Worldwide fixtures

Replies of the public tracker's API at `cview-api.craneww.com/api/v1/Tracking/Shipments`.

- `search-found.json`: the search's reply for the public sample in `numbers.json`.
- `found.json`: the shipment's reply for that sample, with its references, invoices, booking number and
  milestone remarks removed.
- `not-found.json`: the search's reply for `CWLX12345678`, an invented number.
- `shipment-not-found.json`: the shipment route's HTTP 404 reply for that invented number.
