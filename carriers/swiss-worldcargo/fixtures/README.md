# SWISS WorldCargo fixtures

Replies of the Offer and Order portal's Search & Track requests.

- `search.json`: synthetic, in the layout of the order search's reply on the portal Emirates SkyCargo also runs: the
  booking that holds the waybill, with its reference.
- `found.json`: synthetic, in the layout of the booking's reply that the portal's script reads: the waybill, its
  destination and its milestones with their codes, wording, stations and station clocks.
- `search-dusseldorf-boston.json`: the order search's reply for a public waybill of [numbers.json](../numbers.json),
  with its latest milestone.
- `verification.json`: the portal's HTTP 400 for that booking, asked without a reCAPTCHA answer.
- `not-found.json`: the order search's reply, with HTTP 404, for `724-99999900`, an invented waybill whose check digit
  is right.
