# Makizto fixtures

Replies of the Supabase read the adapter makes, `GET /rest/v1/shipments` with the history embedded.

- `not-found.json`: the reply for a well-formed number the project holds no shipment for.
- `delivered.json`, `in-transit.json`: synthetic, in the shape the tracking app's script reads, with invented numbers,
  people and clocks, limited to the fields the adapter asks for.
