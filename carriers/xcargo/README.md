# X-Cargo

Guest tracking for X-Cargo's Fontylink group consignments in Colombia, through
the Big Smart platform its own tracking page asks.

## Retrieval and scope

The adapter sends the page's own request, `GET api.bigsmart.mx/api/web-tracking/{number}?language=es`,
with the site's origin. No account, key or recipient input is needed.

Both canonical tracking identities must agree. The record must belong to Fontylink, which
X-Cargo names as part of its [holding group](https://x-cargo.co/about-us/). Other clients on the
shared platform do not establish X-Cargo ownership, so recognition knows only a Fontylink record.

## Numbers

References are sixteen digits without a check digit, a length other carriers'
low rules take too. X-Cargo's low rule for the length therefore serves Colombia only:
with a Colombian country hint recognition asks X-Cargo first, and a lookup from another
country, or one without a hint, leaves it out unless a provider names it. Lookups from
abroad have found references that open with 26, so a second low rule has recognition ask
about those wherever the lookup comes from. Correos Express opens references with 26 too, so
the opening names neither carrier.

Only the exact HTTP404 missing-record envelope establishes absence. An empty
history, unsupported group, refusal or malformed reply remains a separate failure.
A read that fails to reach the platform is tried once more inside the caller's deadline.

## History and clocks

Registration does not establish custody; the acceptance that follows it does. A
station's later receipt stays in transit. Assignment to a route stays in transit;
the operator's actual dispatch establishes out for delivery. A return to the
delivery station is not a return to sender. All source rows are validated before
deduplication and the output cap. A scan whose code is not mapped keeps the code and the
platform's own words for it, which the shared wording rules read its stage from: such a code
belongs in the map. The order's `customer_municipality` and
`customer_state` are the recipient's town. Proof of delivery, contact details and GPS are omitted,
and so are the scans' stations: the platform files one of the last-mile stations of Medellín under
Bogotá.

The reply states no offset. Its clocks are GMT-6, not Colombia's GMT-5: the platform's former
reply gave the same digits for the public sample with `GMT-06:00` on every scan. The reply runs
oldest first, so of the scans of one second the last is the newest. `estimated_delivery_date` is
the day the order was created, so no estimate is read from it.

## Testing

Set `XCARGO_TRACKING_NUMBER` and optionally `XCARGO_UNKNOWN_NUMBER` outside the
repository, then run `npm run test:carriers:live -- carriers/xcargo`.
