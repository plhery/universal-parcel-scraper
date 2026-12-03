# DM Express fixtures

Replies of the tracking page's `public/track` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the shipment's number,
  status, towns, dates and vehicle position, and the timeline's status names and dates. Names, phones and
  addresses are left empty.
- `not-found.json`: the tracker's HTTP 404 reply for `EDZZ00ZZ00`, an invented number.
