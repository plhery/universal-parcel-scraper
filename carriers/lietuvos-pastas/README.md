# Lietuvos paštas

Tracks Lietuvos paštas items and LP Express parcels through the self-service API behind LP
Express's tracking page. LP Express runs its parcel lockers in Latvia and Estonia under the Unisend
brand, which its rows name for lockers in Lithuania too, so Unisend is an alias. Unisend's own
Latvian and Estonian sites put a script check in front of every page.

## How it works

The tracking page on `lpexpress.lt` asks `api-esavitarna.post.lt`, which answers without an
account, cookie, key or browser. The adapter sends one
`GET https://api-esavitarna.post.lt/v2/tracking/{number}/events` with `Accept-Language: en`, which
picks English wording. A request that fails to reach the service is sent once more within the
budget. The page uses the first version of the same route, which answers a bare list of rows and
so cannot tell an unknown number from a known one without rows; the second version can.

The reply must name the whole requested number. An unknown number comes back with an all-zero mail
identifier and no mails, and only that answer is a missing parcel. A known mail without rows is
inconclusive. The F5 firewall in front of the API rejects some clients, a bare `Mozilla/5.0`
user agent among them, with an HTML page under HTTP 200; that page, HTTP errors and malformed
replies keep their own failure kinds. Recognition uses the same lookup.

The parcel search on `post.lt` reads the same data, but its form sends a proof-of-work token that
its server checks, behind an F5 script check, so it is not used.

## Numbers

LP Express parcel numbers are `CC`, `CH` or `HC`, nine digits and `LT`. They borrow the UPU S10
layout, but many fail its check digit, so the generic postal carrier does not take them.
`lietuvos-pastas-1` suggests Lietuvos paštas at low confidence, because Chronopost's rule for any
S10-shaped number also matches. The adapter takes any two letters, nine digits and `LT`, and any
S10 code with a valid check digit; anything else is invalid without a request.

`lietuvos-pastas-own` names Lietuvos paštas for the codes ending `LT` that are its own and pass the
check digit: its parcels and EMS items, C and E series, whose arrival and customs abroad its tracker
relays, LI and LR letters, whose rows usually end at the export, and LP Express's HC parcels, which it
delivers. The issuer of the other codes does not establish who delivers them: PostPlus, a
consolidator, sends LB items under Lithuania's code, and [SAMUS](../samus/README.md) numbers its own
parcels `LT`. Detection keeps those with the generic postal carrier, and `lietuvos-pastas-s10` makes
preflight ask Lietuvos paštas about them at low confidence.

Mail from abroad reaches Lietuvos paštas when a caller names it, a provider names it, or a result
gives Lithuania as the destination of an S10 item. The service knows such items under the sending
post's code.

Mail sent abroad usually gets no further rows after the export. When the service relays the
arrival at a sorting centre on the recipient's side, the adapter gives that country as the
destination, so the handover asks its post for the rest. The service says such a centre can also
be a transit country's, which comes earlier, so the newest one is taken. Between the export
and such a row a consumer's lookup country stands in. LP Express's own CC, CH and HC numbers are
handed to no other post, as none abroad knows them.

## Notes

Each row carries a public event type, English wording, a clock, a country and often a place. The
adapter maps the types from the API documentation's public event list and keeps the type; a type
the map leaves open goes to the shared wording rules. A message to or from the recipient keeps the
stage of the row before it, and a delivery after a return started reaches the sender, so it reads
as returned. The tracking page leaves out a return label's mail, and so does the adapter.

Every clock carries Vilnius's offset. Rows in Lithuania are Vilnius times. A row from abroad
carries that country's wall clock under the same offset, so it is read in the country's zone, or
kept as a wall clock without an offset when the country has several zones. Pakistan Post's data
gives its offices' wall clocks as UTC times, so the feed shows its rows five hours ahead of
Pakistan Post's own tracker; the adapter reads the UTC time back as the office's clock.

A row's place is a town, a sorting centre or a country, which a row from abroad names in Lithuanian
and the adapter in English, or a parcel locker or post office, by its name, town and postcode. An
Estonian locker is a "pakiautomaat" in the English feed too. The
pickup point is the locker the parcel waits in, with its street address, while it waits there or once
it was collected there, unless it was sent back. Any other street address is a door. On a courier's
round, a failed visit or the delivery it is the recipient's: the row's place and the receiver's
address. Elsewhere, or once the parcel was sent back, it can be the sender's and is left out, as is
the self-service site that creates labels. The feed names two countries otherwise than the standard
Lithuanian list; [identity.ts](identity.ts) holds them and lets rows stored in Lithuanian, at the
self-service site or without an Estonian locker's place keep their row.

## Limitations

The service keeps a parcel's rows for a limited time, after which it answers as a known mail
without rows. The reply has no delivery estimate, weight or service name. Types whose meaning for
the delivery is unclear, such as a hold at an office, are staged only when their wording says
enough.

## Links

LP Express's tracker opens one parcel at `lpexpress.lt/track?parcel={number}`, the address its
copy-link button builds. Archived lookups also used `lpexpress.lt/track/id/{number}`,
`lpexpress.lt/tracking/{number}` and the `num` or `parcel_number` parameter of the former parcel
search on `post.lt`. Links to the current tracker on `post.lt` carry numbers as `parcels` on
`/siuntu-sekimas` and are read, but that page posts its form behind a proof-of-work check, so no
address there opens a result.

## Live test

Set `LIETUVOS_PASTAS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/lietuvos-pastas/adapter.live.test.ts`.
Optionally set `LIETUVOS_PASTAS_UNKNOWN_NUMBER` to check a number the service does not know.
