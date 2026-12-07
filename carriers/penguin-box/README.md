# Penguin Box

Penguin Box parcels are tracked on its own tracker.

Penguin Box s.r.o., based in Brno, runs solar-powered Penguin Box parcel lockers and partner pickup
points in Czech towns, carries parcels between them in electric vans, and handles returns for the
Genesis online shop. Its site is penguinbox.cz.

## Numbers

Penguin Box gives each shipment an ID when the sender pays, which the sender writes or prints on the
parcel. The corpus holds the two its iOS app's screenshots show, whose replies are parser fixtures. No
page states the layout, so there is no rule.

## How it works

The tracking page asks `app.penguinbox.cz/api/trace?shipment=` for one ID without a session or CAPTCHA. The reply
echoes the ID and lists the shipment's states oldest first, each a Czech title, its code and its time, with the time an
extension of the reservation added, and the terms for extending it again while that is possible. The adapter
keeps the states newest first in the page's wording, which adds the extension's days and hours to its title. A
lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the type `NotFound`, "Trace not found", is not found. So is an ID echoed with no states and no
  terms: the tracker answers a run of digits it holds nothing for that way, and the page shows it as
  "Zásilka nebyla nalezena", "shipment not found".
- A shipment with no states that can still be extended has no history yet.
- A reply for another ID is inconclusive: a run of digits can resolve to another shipment. HTTP 429 is a rate
  limit, and another HTTP answer, or a 404 without the tracker's `NotFound`, an unavailable tracker.

## Notes

- Each state's code (`external_status`) gives its stage through the status map; the page shows only the title.
  A cancelled reservation is an exception. A state without a known code is staged by the shared wording rules,
  which do not read Czech.
- A state's time without an offset is kept as a wall clock.
- The tracker writes its IDs with a `Y-` prefix; the adapter compares the echoed ID without hyphens.
- The found reply with an extension is synthetic, in the layout the tracking page's script reads; no public
  shipment shows one.

## Links

Tracking links carry the ID as `track` on the tracking page.

## Testing

Set `PENGUIN_BOX_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/penguin-box`. The not-found check asks an invented ID, or
`PENGUIN_BOX_UNKNOWN_NUMBER` when set.
