# Fixtures

Replies of MyIB's tracking route at `https://tracking.myib.com/api/tracking/events`.

- `not-found.json` is the reply for a number International Bridge does not hold, as the route
  sent it.
- `found.json` is synthetic, built from the fields the tracking page's script reads: the entry's
  number, `success`, `edd`, the parcel's codes, a contact facility and its events, each with a
  status id and name, UTC and local clocks, a location and a comment. Ids 1, 254 and 28 are the
  ones the page reads; 254 and 28 share a time only to exercise the page's reordering, and what
  they name is unknown. The other ids, the numbers, codes, places, clocks and the facility are
  invented. A notice after the delivery shows the page's cut after a final status.
