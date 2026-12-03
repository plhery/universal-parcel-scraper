# Fixtures

- `delivered.html`: deliver-e's tracking page for DeliverDirect's public sample in
  [`numbers.json`](../../deliverdirect/numbers.json), which this host answers too, cut to its title and result panel
  as DeliverDirect's fixture is. Its table writes dates month first. The tests read it for its layout; the adapter
  refuses that waybill as DeliverDirect's.
- `not-found.html`: deliver-e's page for an invented waybill, cut to its title, the empty search input and the "No
  tracking records" notice. It names no number.
