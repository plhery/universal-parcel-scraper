# Spediamo fixtures

Replies of the tracking page's `v1/shipments/tracking?code=<code>` call.

- `found.json`: the reply for the example code on Spediamo's help page, https://spediamo.it/supporto, kept whole. It
  is a demonstration shipment booked with SDA, its scans dated by day only, three without a day.
- `not-found.json`: the tracker's HTTP 404 reply for `A000-000-000-001`, an invented code.
