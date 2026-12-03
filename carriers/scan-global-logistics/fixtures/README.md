# Scan Global Logistics fixtures

- `found.json` is synthetic, in the layout the tracker's script reads: a search listing a second booking whose number
  only contains the one asked, and the booking under it with milestones out of order, one repeated for a second
  container and a planned one without an actual time.
- `not-found.json` is the search's live answer for an invented number.
- `too-short.json` is the service's live refusal of a search under five characters.
