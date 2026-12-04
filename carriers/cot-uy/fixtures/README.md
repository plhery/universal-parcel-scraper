# COT Encomiendas fixtures

Replies of the service the tracking page reads, `api.cot.com.uy/api/v1/parcels/tracking`.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: each movement's status,
  origin, destination and date.
- `not-found.json`: the service's reply for `COTEX000000000001`, an invented code.
