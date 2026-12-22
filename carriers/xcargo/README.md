# X-Cargo

Guest tracking for X-Cargo's Fontylink group consignments in Colombia, through
the Big Smart platform used by its official widget.

## Retrieval and scope

The adapter reads the shared visitor bearer from the public widget script at
`x-cargo.co/wp-content/uploads/BigTracking/big-tracker.min.js`, then requests
`GET api.bigsmart.mx/api/order-logs/{number}?populate=true&language=es` with the
widget's origin. No account or recipient input is needed. Fresh configuration
avoids copying an expiring credential into the adapter.

Both canonical tracking identities and every scan's order binding must agree.
The record must belong to Fontylink, which X-Cargo names as part of its
[holding group](https://x-cargo.co/about-us/). Other clients on the shared platform
do not establish X-Cargo ownership, so recognition knows only a Fontylink record.
An operating-carrier label is not converted into a guessed catalog handoff.

## Numbers

References are sixteen digits without a check digit, a length other carriers'
low rules take too. X-Cargo's low rule therefore serves Colombia only: with a
Colombian country hint recognition asks X-Cargo first, and a lookup from another
country, or one without a hint, leaves it out unless a provider names it. Only
Colombian lookups have found its references.

Only the exact HTTP404 missing-record envelope establishes absence. An empty
history, unsupported group, refusal or malformed reply remains a separate failure.
One network-only retry restarts the two-request flow inside the caller's deadline.

## History and clocks

Registration does not establish custody; the acceptance that follows it does. A
station's later receipt stays in transit. Assignment to a route stays in transit;
the operator's actual dispatch establishes out for delivery. A return to the
delivery station is not a return to sender. All source rows are validated before
deduplication and the output cap. Unmapped scans keep their carrier codes.
A scan's `notes` follow its wording in brackets, and the order's `customer_municipality` and
`customer_state` are the recipient's town. Proof, employees, contact details and GPS are omitted.

Scan clocks retain their stated GMT offsets, including offsets on Colombian
records that differ from the catalog's Bogota zone. The country does not justify
replacing an explicit source offset. Equal-time scans retain their source order.
Driver estimates and map data are not parcel delivery promises, so no ETA is
inferred from them.

## Testing

Set `XCARGO_TRACKING_NUMBER` and optionally `XCARGO_UNKNOWN_NUMBER` outside the
repository, then run `npm run test:carriers:live -- carriers/xcargo`.
