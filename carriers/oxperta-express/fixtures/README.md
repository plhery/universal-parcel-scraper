# Oxperta Express fixtures

Answers of `tracking-pro.oxperta.com/api/tracking/<localizador>`.

- `found.json`: synthetic, since no public number has a live record. It has the fields the tracking
  widget reads: the number, the state, the delivery town, the delivering carrier and the scans oldest
  first, with the clock layouts the widget formats.
- `not-found.json`: the tracker's HTTP 404 body for an invented number.
