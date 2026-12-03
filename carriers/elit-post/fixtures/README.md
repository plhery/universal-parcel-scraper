# Elit Post fixtures

Replies of the tracking page's `api/public/tracking/<number>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the number, the status
  log's keys and times, the system holding the shipment and the incident.
- `not-found.json`: the tracker's reply, with HTTP 404, for `EP000000001`, an invented number.
