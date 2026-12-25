# ShipGlobal US

The adapter reads the public US guest API for FFUSA waybills. ShipGlobal India is a separate
carrier. The existing prefix rule remains a low-confidence suggestion; HTTP recognition asks
the native adapter for a whole, identity-bound dated history.

The public page posts a form-encoded `waybill` to `api.shipglobal.us/api/tracking` without a
session or token. A shipment on the move can take twelve seconds to answer, so the first read
gets fifteen. The response combines numbered checkpoints, newest first, with shipment metadata.
The numbering can skip an index, and a checkpoint can carry its description or location as a
PHP list (`{"0": "…"}`, `{}`); such a description is left out and the checkpoint reads by its
code. The adapter binds `waybill`, checks that `CurrentStatus` names one of the checkpoints by
its code or its wording ("Data Received", "Left JFK airport"), usually the newest but not
always, and preserves all distinct carrier entries. An older record can leave `CurrentStatus`
empty: its newest checkpoint is then the status. The source can repeat Delivered at older
in-transit clocks; these remain visible rather than becoming inferred extra delivery legs.

Unknown and malformed references share an HTTP 400 `Invalid tracking number` reply, so it
remains inconclusive. Other errors, verification and rate limits retain their failure kinds.
Enabled universal providers remain available for fallback.

Clocks have no offsets and remain local times, including overseas scans, except a UTC clock
(`2026-07-03T01:10:20Z`, with or without a fraction of a second), which stays that instant. An
older record has one on every row, another only on the row placed first in the list. Such a row
can be older than the scans after it, so the first checkpoint is current unless a later one is
surely newer: a wall clock is compared with an instant only beyond fourteen hours. The adapter does not
infer a scan location from a destination in the wording, a time zone from the company's home,
or an event from its day-only shipment date. The reply's destination, a town or state and its
country, is the delivery address, and a checkpoint keeps the recipient its wording names.
Proof-of-delivery links are omitted.

## Testing

Supply `SHIPGLOBAL_US_TRACKING_NUMBER` and `SHIPGLOBAL_US_UNKNOWN_NUMBER` privately:

```sh
npm run test:carriers:live -- carriers/shipglobal-us/adapter.live.test.ts
```
