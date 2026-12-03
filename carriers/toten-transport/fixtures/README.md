# Toten Transport fixtures

Replies of the tracking page's `api.php` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: `success`, and the
  shipment's scans (status with its leg and login, code, timestamp, date and time) and pickup and delivery
  places. Its statuses use the phrases the page labels; the codes are invented.
- `not-found.json`: the tracker's HTTP 404 reply for `type=gsin` and `70999999999999999`, an invented GSIN.
- `not-found-sscc.json`: the tracker's HTTP 404 reply for `type=sscc` and `00370999999999999999`, an invented
  SSCC.
