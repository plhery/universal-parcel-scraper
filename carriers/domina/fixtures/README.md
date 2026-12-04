# Domina fixtures

Replies of the service the tracking page reads, `trackingbk.infokairos.com.co/api/v1/tracking`.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the guía and its internal
  id, the sender, recipient, origin, destination and status, and the history's dates and statuses.
- `not-found.json`: the service's HTTP 404 reply for `99000000001`, an invented guía.
