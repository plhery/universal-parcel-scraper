# Veøy fixtures

Replies of the SmartSys Track and Trace page's data actions.

- `found.json`: synthetic, the search block's reply for a consignment, made from the real empty record with the
  consignment's id and number, a freight order and its status filled in, and example parties.
- `events.json`: synthetic, the events block's reply for that consignment, in the layout of its `EventItem` record.
- `events-empty.json`: the events block's real reply for no consignment.
- `not-found.json`: the search block's real reply for `ZZ9999999999999999`, an invented number.
