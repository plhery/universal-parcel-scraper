# DIMEX fixtures

Replies of `tracking.dimex.ws/Tracking/{waybill}`, the call DIMEX's tracking page makes.

- `found.json`: synthetic, in the layout the tracking page's script reads (the waybill, its towns, and the route's
  date, time, wording and note), with the wordings of an archived lookup on DIMEX's tracker and a made-up surname
  in the last row's note.
- `not-found.json`: the tracker's reply for `00000001`, an invented waybill.
- `no-history.json`: the tracker's reply for a public waybill from `numbers.json`, which it still holds without a
  route.
