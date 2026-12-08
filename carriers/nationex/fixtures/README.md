# Fixtures

`public.json` is the reply `GET /api/tracking/{number}?language=en` gives for the first public
sample in [numbers.json](../numbers.json): the shipment's state and state history, the destination
town and its parcel's state history, without scans.

The other files follow the shape of a reply with scans: the shipment's state and state history, the
sender and recipient blocks, and each parcel with its scans newest first, the expected day, help
texts and state history. Numbers, depots, clocks, references, postcodes, positions and the signer
are invented.

- `delivered.json`: one parcel from the label to its delivery, with the photos and the message to
  the recipient next to the scans that record them.
- `transit.json`: one parcel between depots, with its expected day.
- `created.json`: only the label.
- `multi-parcel.json`: two parcels that share their first scans; one is delivered and the other
  is still out for delivery, so the shipment is partially delivered.
