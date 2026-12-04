# Fixtures

The replies are `track-shipments/details`'s JSON for one waybill, as the adapter posts it.

- `delivered.json` is synthetic, in the layout the tracking page's script renders: a booking from
  Colombo to Malé and rows of date, note and airport, out of order, with a repeated row and one
  without a note. Numbers, weights, clocks and notes are invented.
- `not-found.json` is the tracker's HTTP 404 answer for an invented waybill, the same words it
  gives for a failure.
