# TAP Air Cargo fixtures

Replies of the e-Tracking call `retrieveCargoETracking`.

- `found.json`: synthetic, in the layout of the cargo system's reply: the waybill's number, airports and cargo
  messages, each with its sequence, segment, code, wording, day and time. Its waybill is invented.
- `not-found.json`: the tracker's HTTP 400 reply for `047-99999992`, an invented waybill with a valid check digit.
