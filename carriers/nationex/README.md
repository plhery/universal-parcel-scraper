# Nationex

Tracks Nationex shipments and parcels in Canada through the service behind Nationex's own
tracker. Courant Plus, the Montreal cargo-bike courier Nationex bought, now sends its site to
Nationex, so its name points here.

## How it works

The tracker at `nationex.com/reperage/{number}` is a single-page app that asks
`nationex.com/api/tracking/{number}?language=en` for the shipment with a plain GET. The adapter
sends the same GET, without a cookie, and does not follow redirects. Only an owner's link adds a
key; no account, CAPTCHA or browser is needed. A request that fails to reach Nationex is sent once
more within the budget.

A known number gets the shipment as JSON: its state and state history, the destination town and
each parcel with its state, state history and expected day. A lookup without the owner's key gets
no scans, so the adapter reads the rows the tracker shows instead: the state history of the parcel
in view, else the shipment's, with their clocks and English wording, and the pickup-point events
for a parcel left at, collected from or returned by a pickup point. Scans are still read when a
reply has them.

An unknown number gets HTTP 404 with the message `Nationex API request failed.`, which the tracker
also reads as not found. Any other HTTP 404, such as a missing route, and HTTP 410 stay
inconclusive, as do redirects and other error objects. The old service's HTTP 200 notice
`{"code":404,"message":"Sorry, no results."}` still reads as not found. A Cloudflare challenge,
rate limits and other HTTP errors keep their own failure kinds. Recognition uses the same lookup.

## Numbers

A shipment number is nine digits; a parcel number is the shipment number followed by the parcel's
two-digit position. They carry no check digit. Nine and eleven digits are shared with several
carriers, so the rule `nationex-1` is a low-confidence suggestion with `servedCountryLookupsOnly`:
recognition asks Nationex only for lookups from Canada, where it delivers, and elsewhere only when
the caller or a provider names it. Anything other than nine or eleven digits is invalid without a
request.

The service also matches delivery-notice numbers and sender references, and then answers with the
shipment they belong to. The reply counts only when its shipment number, or one of its parcel
numbers, is the number asked; any other shipment is inconclusive. A shipment number covers every
parcel in it and a parcel number only that parcel.

## Notes

- Scans carry a numeric code, the depot's town and English and French wording. Codes are mapped in
  [status.ts](status.ts); other codes go to the shared wording rules. A message to the recipient
  and a photo move nothing.
- State rows keep their state as the code and are staged by the state map. The pickup-point
  events use codes of the scans' series, which the tracker words as a drop at, a collection from
  or a return by the pickup point; it lists no other code. A delivery state at a drop's clock is
  the drop, so the drop replaces it, and the parcel waits at the pickup point until a collection
  follows.
- The current stage is the state Nationex keeps for the shipment, or for the parcel asked for,
  which its tracker shows as the current step. A shipment of several parcels repeats their shared
  scans once per parcel; identical rows are kept once, and a partial delivery stays in transit
  while one parcel's delivery scan is the newest. As in the tracker, a problem or cancellation at
  the end of the state history counts before the state follows it. A failed-delivery or problem
  scan stands until the shipment is delivered, returned or held. The scans decide when the state
  is unknown.
- Clocks are wall clocks without an offset and are kept as local times.
- The estimate is a parcel's range of days, `EstimatedDeliveryDateRangeStart` to
  `EstimatedDeliveryDateRangeEnd`, as the tracker shows it, with the expected day standing in for a
  missing end. A span of clock times within those days, `EstimatedDeliveryDateTimeStart` to
  `EstimatedDeliveryDateTimeEnd`, narrows it to that slot, else `EstimatedDeliveryTime` on a single
  day narrows it to that time. The tracker shows neither, and once the parcel is delivered the time
  is the delivery's, as the public sample's reply shows. A shipment takes the estimate of its parcel
  that ends last. It is shown only between the pickup and the delivery, as on the tracker, and is
  dropped once a newer day's scan has come. Clock times with an offset, a time of another shape and
  `EstimatedDeliveryDateTimeExact` are not read, and a filled one is named in `unread_estimates`.
- The recipient's postcode and town are their address, as far as the reply gives them; a public
  reply gives the town alone. The delivery scan's contact is the signatory. Replies with scans also
  carry the recipient's map position, the handheld's position on each scan, photo and signature
  ids, sender references, weights, notes and help texts. None of them is read.

## Limitations

Nationex's firewall refuses many addresses with an HTTP 403 page, `Request Blocked: Policy
Violation`, whatever the client. The refusal reads as a challenge. Ship24 has the depot scans of a
Nationex shipment once Nationex is named to it, so a parcel filed under Nationex still gets a
history there; its rows come without codes and are read by their wording.

Delivery-notice numbers and sender references are not tracked. Public replies list state changes,
not depot scans, so events carry no place unless a state row names one. Nationex purges older
shipments, which then read as not found.

## Links

Nationex's tracker opens a number at `nationex.com/reperage/{number}`, or `/tracking/` in
English.

## Live test

Set `NATIONEX_TRACKING_NUMBER` outside the repository, or use a public sample from
[numbers.json](numbers.json), and run
`npm run test:carriers:live -- carriers/nationex/adapter.live.test.ts`.
Optionally set `NATIONEX_UNKNOWN_NUMBER` to check a number Nationex does not know.
