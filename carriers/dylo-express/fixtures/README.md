# Dylo Express fixtures

Replies of the tracking app's `/analytics-api/tracking/<guide>` call.

- `found.json`: synthetic, in the layout of the fields the tracking app's script reads: the guide's number,
  carrier, service, status and dates, its tags, the origin's and destination's towns and the scans' date, time and
  description.
- `not-found.json`: the tracker's reply, with HTTP 404, for `DYL-00000000`, an invented guide.
