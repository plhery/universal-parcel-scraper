# Vélocité fixtures

Replies of the home page's `apitrack.php` call.

- `found.json`: synthetic, in the layout of the fields the tracking box's script reads: the status, the date and
  the signature, left empty.
- `not-found.txt`: the tracker's reply for `999-9999999`, an invented code: PHP notices, then the object with the
  not-found wording and an empty date.
