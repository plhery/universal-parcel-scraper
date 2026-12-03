# Fast Track fixtures

Replies of the tracking page's `package-tracker` services.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the shipment's state, the
  scans' state, detail, date, hour and receiver, and the agreed delivery date.
- `not-found.json`: the national service's reply for `FT0000000001`, an invented code.
- `international-error.json`: the international service's reply, HTTP 500, for the same invented code.
