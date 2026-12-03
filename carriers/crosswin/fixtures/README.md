# Crosswin fixtures

Replies of the tracking page's `app/v2/public/shipment/<number>/history` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: a shipment of two parcels,
  each with its waybill and its statuses' time, place, country, Polish and Romanian names, hidden flag and staff
  fields. Its number is `CWTEST0000000001`.
- `not-found.json`: the tracker's reply, with HTTP 404, for `CWZZ00000001`, an invented number.
