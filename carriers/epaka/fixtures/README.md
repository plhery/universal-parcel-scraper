# epaka.pl fixtures

Replies of epaka's public `GET /v1/tracking` call.

- `found.json`: synthetic, in the layout epaka's OpenAPI document gives the reply (`TrackingDetailsResponse`): the
  scans' time, code and status text, and the courier's id, name and logo from its public courier list. It holds a
  repeated scan.
- `not-found.json`: the API's HTTP 404 reply for `EPZZ0000000001`, an invented waybill.
