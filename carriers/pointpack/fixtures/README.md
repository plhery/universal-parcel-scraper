# Pointpack fixtures

- `found.json`: synthetic. No public number answers, so it is built in the layout the tracking page's script reads: a
  list of scans with `date`, `operator`, `state`, `place` and `notes`. It holds a repeated scan and a code the page
  does not know.
- `not-found.json`: the tracker's real HTTP 404 body for `PX9999999901`, an invented number.
