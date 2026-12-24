# SWISS WorldCargo

SWISS WorldCargo shipments are tracked on its Offer and Order portal.

SWISS WorldCargo, the cargo division of Swiss International Air Lines, carries air freight on SWISS's flights from
Zurich and Geneva.

## Numbers

Its air waybills are the prefix 724 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Public ones are in [numbers.json](numbers.json).
Eleven digits are also GLS's and other carriers', so detection suggests SWISS first at low confidence, when the
waybill check digit passes, and recognition asks the lookup, which confirms the waybill.

## How it works

The portal is Accelya's, the one [Emirates SkyCargo](../emirates-skycargo/README.md) and
[Virgin Atlantic Cargo](../virgin-atlantic-cargo/README.md) run; Virgin Atlantic's adapter is this one with its own
site, tenant and status table. The adapter makes the three requests its Search & Track box makes for a visitor without an account, each naming the tenant (`x-tenant: LX`)
and the application (`app-id: OO002`), as the portal's script does:

1. `POST /api/uaa/guest/oauth/token?productName=offerandorder` signs in as the public guest client (`mercator`,
   with an empty secret) and returns a bearer token.
2. `POST /api/order/services/cargo/v1/orders/actions/search?view=summary` with the eleven digits finds the booking
   that holds the waybill. The reply names the waybill, which must be the one asked for.
3. `GET /api/order/services/cargo/v1/orders/b<booking reference>` opens the booking with its milestones. SWISS's page
   sends it with a reCAPTCHA answer, and the portal refuses it without one (HTTP 400), so the adapter then returns the
   latest milestone, which the search's reply holds, as a shortened history. Virgin Atlantic's portal opens it.

A lookup that fails to reach the portal or hangs starts over once with a new guest session.

- The search answers a waybill without a booking with HTTP 404 and `BOOKING_NOT_FOUND`, which the page words "There
  is no matching result found for your shipment reference.": not found.
- A booking without milestones has no history yet.
- A search or booking for another waybill or a server error is inconclusive.
  HTTP 403 or a verification page is a challenge and HTTP 429 a rate limit. A redirect or another HTTP answer,
  a 404 without that code among them, is an unavailable portal, and a 401 or an unreadable reply a changed service.

## Notes

- Without the application header the order search answers every waybill with a server error, which Emirates' copy
  of the portal does not require.
- Milestones keep each station's wall clock, as the page shows by default. On Emirates' copy of the portal the
  reply's `achievedUTC` sits hours off the flights' own times, so it is not used.
- The history keeps the reply's order, the latest first: a station can file a flight's manifest after the flight
  left. A manifest keeps the stage before it; an arrival notice or a delivery away from the waybill's destination is
  a step on the way.
- The wording is the reply's own and names the flight, its date and its leg.
- The booking's product is the service, and its weight is read in kilograms (`K`), the whole waybill's.

## Limitations

- Only the latest milestone is read for a booking behind the reCAPTCHA.
- Pieces, the flight schedule and delay notes are not kept.
- When several bookings hold the waybill, the first one in force is read.

## Links

The result page names the waybill in its address fragment (`#/shipments/list?type=D&values=<eleven digits>`), which
opens the search. A pasted link is read there.

## Testing

Run `npm run test:carriers:live -- carriers/swiss-worldcargo`. It tracks a public waybill, or
`SWISS_WORLDCARGO_TRACKING_NUMBER` when set outside the repository. The not-found check asks an invented waybill, or
`SWISS_WORLDCARGO_UNKNOWN_NUMBER` when set.
