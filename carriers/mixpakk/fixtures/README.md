# Mixpakk fixtures

Replies of `apps.mxp.hu/nyomkovetes/query.php`, the call the tracking page at mixpakk.hu makes.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: `success` and the parcel's
  statuses, oldest first, each with its wording and its time in milliseconds since 1970, one of them twice.
- `not-found.json`: the tracker's reply for `MXZZ00000001`, an invented number.
