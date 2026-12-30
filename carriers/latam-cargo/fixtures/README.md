# Fixtures

- `delivered-domestic.html`: the tracking tab LATAM Cargo returned for the public domestic service
  order in `numbers.json`, cut after the event table, with the receiver's name on the delivery row
  replaced by a placeholder. The tracker serves it in ISO-8859-1; the file is UTF-8.
- `empty-tab.html`: the tab the tracker sends now and then for the same order with nothing in it, cut
  before its unused dialog and style sheet.
- `not-found.html`: the tracker's whole reply for an invented number.
