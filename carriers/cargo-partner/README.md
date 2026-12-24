# cargo-partner

cargo-partner, from Fischamend near Vienna and part of Nippon Express, forwards air, sea and road freight worldwide.

## Numbers

No public page shows one of its numbers, so there is no rule. The tracker takes a SPOT ID, an air waybill, a bill of
lading, a container number or the customer's reference. The adapter takes 8 to 40 letters and digits with a digit,
without spaces, dashes, dots or slashes.

## How it works

1. `direct`: one GET, as the tracking page at `https://public-tracking.cargo-partner.com/` sends it, with no key or
   cookie: the number as `search` to `https://public-tracking.cargo-partner.com/backend/shipment/public-tracking`,
   with cargo-partner's SPOT tenant `CP` in the `X-Spot-Frontend-Domain` header.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is status OK with up to ten shipments. No shipment is not found. A shipment whose SPOT ID or reference is
the whole number is read: its milestones, newest first, and its status code. A reply with only other shipments, or
with several shipments under the number, is inconclusive, and so is any status other than OK. A shipment without a
reached milestone has no history.

The reply layout comes from the tracking page's script and its English locale file: no public page shows a current
number, so the found fixture is synthetic.

## Notes

- The page shows a reCAPTCHA before a search, but only the page checks it: the backend answers without its token.
- The backend matches a search in part and on numbers the reply does not echo, such as waybills and containers, so a
  short search returns other people's shipments. The adapter refuses searches under eight characters and reads only
  a shipment that echoes the whole number as its SPOT ID or reference; it drops every other shipment in the reply. A
  search by waybill, bill of lading or container is therefore inconclusive unless the shipment's reference repeats it.
- The shipment's status code sets the stage. Closed and merged shipments say nothing of the cargo, so their
  milestones set it.
- Milestone times are UTC instants; the page shows only their dates. A milestone not reached yet is the plan and is
  not read, nor is who entered a milestone. The consignee's country is the destination; the shipper's, the reference,
  the mode and the route are not read.
- The same backend serves other forwarders' SPOT trackers under their own tenants; the adapter asks only `CP`.

## Limitations

- The tracker shows shipments of the last 90 days.
- Parcels that cargo-partner hands to a parcel carrier are tracked by a separate call on the page and are not read.

## Links

The tracker's script reads a search from its address, but no public page shows how a shipment opens, so there is no
link rule.

## Testing

Set `CARGO_PARTNER_TRACKING_NUMBER` (and `CARGO_PARTNER_UNKNOWN_NUMBER` for the not-found answer, an invented number
by default) outside the repository and run `npm run test:carriers:live -- carriers/cargo-partner`.
