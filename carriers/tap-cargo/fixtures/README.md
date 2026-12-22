# TAP Air Cargo fixtures

Replies of the e-Tracking call `retrieveCargoETracking`.

- `found.json`: synthetic, in the layout of the cargo system's reply: the waybill's number, airports and cargo
  messages, each with its sequence, segment, code, wording, day and time. Its waybill is invented.
- `zurich-sao-paulo.json`: the reply for a public waybill of [numbers.json](../numbers.json), from Zurich over Lisbon
  to São Paulo, with most of its repeated flight plans cut.
- `not-found.json`: the tracker's HTTP 400 reply for `047-99999992`, an invented waybill with a valid check digit.
