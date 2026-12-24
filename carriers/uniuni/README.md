# UniUni

Tracks individual parcels recognized by the official anonymous tracking page.
Universal providers name the carrier by its former company name, UNI Express,
which is its alias.

## How it works

One bounded GET uses the site's fixed public web configuration. Active parcels
also use the optional estimate service. Its website configuration is discovered
from the current official page and cached in memory; no key is embedded for that
service. No browser, account or session bootstrap is needed. Both responses must
identify the whole parcel; master shipments with multiple pieces remain inconclusive.

## Notes

Corrected per-scan seconds provide instants. The older numeric clock field
encodes local wall time and is excluded. A cross-border shipper's or a partner's scan has no
such seconds: its local clock is read at the offset stated with it (`offsetByGMT`), which can be
Toronto's for a scan in another province. A scan with no offset can name another country's zone
(London for a scan in Quebec), so its clock becomes an instant only when its state or province
keeps that clock then. Either reading keeps the list's order against the scans with corrected
seconds and is not after the lookup. Other scans retain local clocks in provider
order without advancing freshness. Impossible local dates retain their original
text. Current status comes from
the latest actual scan. The legacy estimate field is excluded because the
current page uses a separate service with an explicit enabled flag. Coordinates, operators and proof
images are excluded.

A delivery or a failed attempt shows UniUni's detailed sentence (`pathInfo`), after the short English
summary when the sentence does not hold it, and its address (`pathAddress`) becomes `receiver_address`.
A "due to" that ends either without a reason is left out. What the sentence on a delivery holds in brackets, where
the driver left the parcel, is `delivery_note`. A shipper's name on the scans is the sender; an account number in its
place is not.

A scan's place is its city and province, UniUni's only field for where it was scanned. The
province is not added to a city that already ends with it, as `Mississauga ON Canada`, and
`Canada/ON/Toronto` reads `Toronto, ON`. `UNI DATA CENTER`, where a shipper's notice is booked, is no place. They
can name a gateway or a hub's region rather than the warehouse that scanned, so an arrival
scan can sit hundreds of miles from the delivery round that starts minutes later. The other
place fields name the destination or the recipient, and never place a scan.

After a handover, a partner courier's scans arrive without UniUni's English
summary, as does a Uni Store drop-off, which also has no status code. Their own
short scan text is kept as the description; they carry no corrected seconds.
Cross-border shippers' scans arrive the same way, but with code 202 on every row
until delivery, so code 202 on such a row is read by its wording: it otherwise
means out for delivery. The shipper's notice that its data reached UniUni ("Your parcel is
on its way to UniUni") is registered, as UniUni's own "Order received" is: UniUni does not
have the parcel yet. Its hand-over "to the courier supplier", UniUni, is in transit, as JiaYou,
OCK and Yanwen read it: UniUni's own receipt follows hours later, where the shared rules
would read a hand-over to a courier as the delivery round. The app's review asks the same
map by code (`statusMap`) and leaves 202 open but for those two rows, since a stored row
does not say whose scan it is. The parcel's
country, the United States or Canada, is the destination.
UniUni's [status reference](https://help.ship.uniuni.com/en/api/shipment-status-reference) gives the codes
of an order it does not hold yet, of a partner's counter and of each delivery round.
Detection claims the `UUS`, `UUSC`, `4C…US` and `U9999` formats, and `UR` with
seventeen digits, the tracking ID of UniUni's seller platform, which its tracker
follows; a `URB` batch ID names no parcel. Cainiao follows the `UUSC` numbers of AliExpress
parcels from China, before UniUni has them, so detection lists AliExpress as an
origin beside UniUni. It suggests UniUni for other `U` and
fifteen-digit references, which Canadian parcels carry.
Cross-border shippers' references of two letters, two digits, `CAA0`, a letter
and nine digits only suggest UniUni: Intelcom's tracker accepts them too. JiaYou
Express's own, opening `JY` or `GV`, are named as JiaYou's: its tracker follows them
from China, UniUni's rows included. Every public one with the letter `U` was
JiaYou's, so another shipper's is only suggested for UniUni. Those for the
United States carry `USA0` instead; no public sample shows one, but UniUni's tracker
follows them. JiaYou also writes `JY`, two digits, `CA`, two digits, `A` and nine
digits; JiaYou's tracker and UniUni's follow those, and they suggest JiaYou, then
UniUni. SpeedPAK hands eBay's parcels for Canada to UniUni under `JY`, two digits, `9V`,
two digits, a letter and nine digits, which suggest UniUni alone. A Canadian shipper's references of `N`, two
digits, `T` or `E`, a digit, `D` and ten digits reach both UniUni and Neighbour Express:
UniUni's tracker lists them with the shipper's notice and Neighbour Express's with
its first row, so they suggest both. Another Canadian shipper's references, `SPRCA` and
eleven digits, suggest UniUni alone: its tracker follows them, and no public page shows one.
Recognition looks them up at UniUni, whose tracker lists a reference it does not
know as invalid.

## Delivery estimates

The [official tracking client](https://www.uniuni.com/tracking/) also posts to
`https://sj.uniexpress.ca/version2/orders/edd_information` with a `tnos` array
and its public website key. It needs no account or browser session. The reply
identifies each parcel by `tno`, with `edd_enabled` and `delivery_estimate`;
an enabled record can still have no estimate.

Only enabled estimates are kept. Dates remain dates; complete windows use their
own explicit zone when it settles an unambiguous clock and otherwise retain
local clocks. An invalid window retains its valid day. Estimate clocks never
change scan clocks. Optional configuration or estimate failures leave history
usable. Delivery and return histories suppress estimates, and recognition reads
history alone.

## Live test

Set `UNIUNI_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/uniuni/adapter.live.test.ts`.
Optionally set `UNIUNI_UNKNOWN_NUMBER` to check an absent parcel.
Set `UNIUNI_ESTIMATE_TRACKING_NUMBER` to check an active parcel with an enabled estimate.
