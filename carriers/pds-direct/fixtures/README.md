# PDS Direct fixtures

Replies of the tracking page's `GetTrackTraceInfo` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the status name and
  colour, the order with its collection and delivery stops, timeslots, drivers, proof of delivery and goods,
  and the scans' times and wording. The addresses, names, photo and signature are left empty.
- `not-found.json`: the tracker's reply for `00000000-0000-4000-8000-000000000001`, an invented reference.
