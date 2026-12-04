# WPX fixtures

Replies of the RapidShip Quick Track page's `Shipments/Summaries` search.

- `found.json`: synthetic, in the layout of the fields the page's script reads: an on-demand order's number, type,
  milestones (ordered, picked up, delivered) and delivery estimate, its origin's and destination's city and state,
  and the fields the adapter leaves out, empty.
- `not-found.json`: the tracker's reply for `58316247`, an invented number.
