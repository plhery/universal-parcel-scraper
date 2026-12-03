# NK Logistic fixtures

Replies of the tracking page's `getParcelHistory` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: `success` and the statuses,
  each with the number, a status code, its wording and its date. One code is not among those the page shows.
- `not-found.json`: the tracker's reply for `NKZZ0000000001`, an invented number.
