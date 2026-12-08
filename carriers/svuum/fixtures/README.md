# Svuum fixtures

Replies of the tracking page's `get_status_multiple` call on live.svuum.com.

- `found.json`: synthetic, in the layout of the fields the tracking page's script and template read: the delivery of the
  number asked for and another found by one of its details, each with its number, the order's details and their
  labels, and its statuses, newest first, with their wording, time, remarks and icon. The time is written as FarEye
  writes it in E24's public sample (`../../e24metro-ca/fixtures`).
- `public-sample.json`: the tracker's reply for the public number in `../numbers.json`: a delivered order, its
  statuses with their wording, code and time in twelve-hour time, and remarks.
- `not-found.json`: the tracker's reply for `SVZZ00000001`, an invented number.
