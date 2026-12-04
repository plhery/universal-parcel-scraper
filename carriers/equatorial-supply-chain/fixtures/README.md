# Equatorial Supply Chain fixtures

Replies of the ERP lookup the query page asks, `erp.api.jiwangyun.com/tms/tracking/getTracking`.

- `found-synthetic.json`: synthetic, in the layout of the tracker's reply: the number, code 200, the onward channel and
  number, the countries, the status and the scans' time, place, wording and status.
- `not-found.json`: the tracker's reply for `TEST0000000001`, an invented number: code 404 "NoData".
