# BQC Logistics fixtures

Replies of the tracker's `customerService/queryTracks` call.

- `found.json`: synthetic, in the layout the tracker page's script reads: the customer's order number, BQC's and the
  express network's numbers, the destination, the latest text and the scans' time, place and text. The numbers and
  scans are invented.
- `not-found.json`: the tracker's reply for `BQZZ00000001`, an invented number.
