# BHS Logistics fixtures

Replies of the tracking page's `api/tracktrace/<number>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads and of the tracker's
  replies: the waybill number, the status code, wording and time, the recipient, a reference and the unloading
  date.
- `not-found.http`: the status line and headers of the tracker's answer for `9900000001`, an invented number,
  whose body is empty.
