# Chronopost

Chronopost France, including Chrono Shop2Shop and partner scans after export.

## Retrieval

One direct HTTP POST calls `trackSkybillV2` on the
[official tracking service](https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS?wsdl).
The operation requires only the language and whole tracking number, with no
account credentials or browser. The returned `skybillNumber` must match.
An identity-bound, successful empty event list is not-found; service errors,
SOAP faults, blocked pages and malformed replies stay failures. A request that
fails to reach the service, or hangs, is sent once more as the `retry` step:
the first gets half of the budget, so the second fits in the rest.

The service includes international scans and the partner reference that
[La Poste's unified feed](../la-poste/README.md) can omit. That feed has no
reliable completeness flag, so it does not substitute for Chronopost history.
Shop2Shop's `tracking-ws-rest` endpoint can require a browser challenge.

Scans are worded in English for a reader of English. The adapter asks in French, which the map
reads, and words each scan whose French is in [language.ts](language.ts) under its code with
Chronopost's own sentence for `en_GB`, taken from the service's replies for public numbers. The
courier's way to a pickup point (RB) stays French: Chronopost's English words it as the parcel
waiting there. The service's German and Spanish word several scans as another, so a reader of
those languages keeps the French. The status map, the scan templates and the identity policy read
a worded scan as its French, so a scan read in two languages keeps one row.

The service gives no delivery estimate, which the public page shows. While the
parcel is on its way and no scan names a day, the tracker asks the page's
`tracking-no-cms/suivi-colis` fragment, which answers plain HTTP when the request
names the page as its referrer; Cloudflare refuses it otherwise. Its banner's
"Date de livraison estimée", a day and its slot, becomes the expected delivery
when it names the requested parcel, unless it falls before the newest scan's day.
Cloudflare challenges the fragment from server and proxy addresses, whatever
the request says. After that 403 the
browser service, when configured, opens the page, which asks the fragment
itself, and the rendered banner gives the estimate. Clearance cookies the
browser earns do not carry over to plain HTTP. The estimate is optional: within
at most four seconds of what is left of the budget for the fragment, then
fifteen for the browser, a refusal or any other reply leaves the history
without one. Recognition does not ask for it.

The browser's read is the lookup's `trawl` step, and the whole read its
`estimate` step: `ok` with a day, else the reason it has none. `no_estimate`
means Chronopost hides the banner or leaves its day empty, `estimate_passed` a
day before the newest scan's, `estimate_refused` a refusal with no browser
service, and `estimate_unread` a reply worded otherwise, for another parcel or
without the banner the page says it shows. A page that stops giving days then
shows in the step's counts rather than as parcels without one.

## Routing and interpretation

Dedicated postal prefixes select Chronopost when their S10 check digit passes
and only suggest it when it fails. Their suffix can be a code of Chronopost's own, such as TS, JF, JB, RV or VF,
rather than a country, so these numbers are not international mail. The
common TS, JF and JB suffixes also select Chronopost after any other
two-letter prefix, with or without an S10 check digit: such numbers often
carry none, and no other carrier issues them. RV and VF have rarely been seen
outside the dedicated prefixes, so there they only suggest Chronopost, with or
without a check digit. Other posts' codes suggest Chronopost only when their
S10 check digit passes: a failed one is a mistyped number, which Chronopost's
hubs never scanned. A fifteen-character numeric identifier
must pass the shared DPD check-character validation. The fourteen digits
without their check character, as DPD's notices print them, suggest Chronopost
too, beside the DPD network's other carriers: Chronopost answers either form
for a DPD parcel it delivers in France, and only the parcel's destination tells
the carriers apart. Numbers from DPD France's own depots, starting 10, stay DPD
France's. These shapes suggest a lookup, not carrier ownership. For a lookup from abroad,
recognition asks Chronopost about another post's code or DPD's fourteen digits only once the other
carriers miss it (`servedCountriesOnly`): such a number is most often the destination's or another
DPD unit's.
XM, XN, XR, XS, XU, XW, FZ, PC or ZM, twelve digits and a check character select Chronopost: its
tracker answers those numbers, which no public source documents. The character, a digit or a
letter, follows ISO 7064 Mod 37,36 over the whole number, as in the DPD parcel number. XN, XS or
XW and twelve digits without it, or with one that fails, only suggest Chronopost, as a failed one
does behind XM, XR, XU or PC. Behind any other two letters a passing character only suggests
Chronopost: its tracker answers parcels with letters such as AH, DM and SG, and one number of
another carrier in 36 passes by chance. Without the character, the tracker answers other letters too,
for a parcel filed under Chronopost: no rule suggests it, as many forwarders' numbers have that
shape. FL, GC, GL, HY, MC, MK, MP, NT, NX or SA, nine digits and FR without an S10 check digit suggest
Chronopost: its own tracker answers them, so the failed digit is no typo.
EE, EL, GC, GL, KU, NT or NX, or two letters of which the first is A, D, F, M, P or X, nine digits and
FR with the check digit select Chronopost (`chronopost-el`, `chronopost-fr`), not La Poste as other
French postal numbers do: Chronopost's tracker answers numbers with these letters with its own scans,
though those seen with GC, GL, NT and NX failed the check digit. La Poste's feed does not know the EL
ones and relays Chronopost's scans for the others it was asked about. Every other pair of letters stays
with La Poste, whose own letters, registered items and parcels start C, L and R.

Chronopost also answers for other posts' letter and parcel items that pass
through one of its hubs, often with that single scan. La Poste delivers those
in France and its overseas departments and holds their whole history, so such
an item names La Poste as its delivery carrier. EMS items, French items and
Chronopost's own codes do not: Chronopost delivers inbound EMS itself. Nor is
the destination's post proposed for them, though their shape passes the S10
check: La Poste's feed relays Chronopost's scans and would take the parcel over.

A scan's location is its office, or the depot Chronopost names for a partner's
scan abroad. Office labels that name a service rather than a place give none:
"Service d'avisage" on notifications and "CHRONOPOST NETWORKS" abroad. The
shipper's preparation (`DC`) has a place only at an agency: any other label is
the shipper, or where it booked ("Web Services"). The app's scan-identity policy
lets a scan stored with one of them keep its row once it loses it, provided its
instant, wording and known stage agree. Earlier releases read Chronopost's scans
from La Poste's feed, to the minute, under La Poste's codes and without an
office. A scan in the same words less than a minute from such a row takes it
over, whatever stage either map read, unless another scan of the history could
claim it.

Scans retain their supplied offsets and seconds, except at a partner's depot or town in a
country on another clock than Paris: Chronopost gives such a scan that place's wall
clock under Paris's offset, the wall clock the partner's own feed shows. So do its customs,
agency and pickup points in Guadeloupe, where a parcel would otherwise land hours before its
flight could. Such a scan keeps that wall clock alone, and its place dates it. Réunion's scans
keep their instant: nothing has shown whose clock they are on. Offset-less clocks stay
local. Notifications, payment notices ("Information paiement"), the recipient's delivery
instructions and an agency's hold
("Colis en attente") retain activity without changing the last established shipment
stage. So does the sender's announcement ("Colis en cours de préparation chez
l'expéditeur") once the carrier has the parcel, since the sender's data can reach
Chronopost after the departure sort. The sender can date that announcement at the drop-off
it plans, days ahead: a row dated more than 15 minutes after the read is no scan but a step
written ahead (`planned_events`, its clock in `written_ahead`). A courier's drop-off at
the pickup point (RB) after the round that carries the parcel there keeps the stage too; it
can come hours before the point's arrival scan, or after that scan. A hold (IP) whose comment says a point will
get the parcel within 24 hours ends the round instead. Before the parcel
has moved, a pickup point's scan of it at another point than the one planned is the
sender's drop-off there, which the point hands to the courier next: it accepts the
parcel, which does not wait for the recipient. The point's hand-over to the courier
(TT) is part of that acceptance too, a minute before the courier's take-over (PC). Once
the parcel has moved, that hand-over, like a take-over, is the parcel going on: a point
gives a parcel back to the courier on the round, who leaves it at another point. The
drop-off point can also record it after the delivery, which it leaves delivered. A
collection has no scan of its own: the departure agency's sort (SC, EC) right after the
sender's announcement is the acceptance. Observed
codes are used only when their wording agrees, because partner scans can reuse
codes; a code can carry several wordings, each read on its own. A delivery partner's
missed round (N, "Colis non livré", with or without a reason after the colon) is a failed
attempt for each reason the map holds; a reason not seen yet waits for review, since a
refusal or a damaged parcel would be no attempt. Chronopost can write
a scan twice, such as the arrival at a pickup point under two of its codes or a depot's
sort under one: in the same words at the same place, less than two minutes apart, it is
shown once. So is a scan filed at one second under a depot's own name ("ROISSY INTER CHRONOPOST")
and under the network's ("Roissy - Paris - FR"), at the depot's own. A failed attempt listed bare and with its reason after " : " at the same second
and place is shown once, with its reason. Another failed attempt within 30 minutes, with no
round between, often past the recipient's instruction, is that attempt told again: a notice.

Once a scan sends the parcel back to the sender, it is an exception with no
delivery estimate. A movement, a round or a wait at a pickup point after that is the
return's, an exception too, and a delivery reaches the sender, so it is `returned`.

A delivery instruction can carry the redelivery day the recipient chose, and
scans can carry the booked appointment window. The newest scan with either
becomes the expected delivery, a redelivery day replacing a window on the same
scan; an unreadable value gives none. A window within one day is that day's
slot; one across days keeps its first and last day. "Livraison prévue lundi
prochain", which follows the delivery depot's Saturday sort, plans the delivery
for the coming Monday when it comes from Friday to Sunday; earlier in the week
it could mean a week later and names no day. Each lapses once a later scan is
not progress towards that delivery or falls after its last day.

While the parcel waits at a relay or locker, that becomes the pickup point: its
name, then its street and town on their own lines when its address has the
usual name, street, postcode, city and country layout. A scan names it as the
pickup point, or as the delivery point together with how the parcel is
collected or the relay's own reference ("Point de proximité"); a delivery point
alone can be the recipient's home. A post office can come as its name alone. A
parcel collected there keeps it; one brought to the door has none, even after a
wait at a point. A delivery point no scan says
how to collect from is the recipient's address (`receiver_address`), except the one in the
sender's announcement and the one in a recipient's instruction to collect ("Mise à disposition
dans un relais Pickup"): those are the relay chosen for the parcel.

Chronopost gives no opening hours. Its relays, lockers and post offices in France are the Pickup
network's, which La Poste's public locator lists, so while the parcel waits the tracker searches the
locator for the point's address ([locator.ts](../la-poste/locator.ts)) and gives the hours
(`pickup_hours`) of the one place there with the same name, street and postcode. A point named
without its address, one abroad and one the locator does not list have none. The answer is kept
for a day, recognition never asks, and a failure leaves the history as it is.

Chronopost's comment on a scan (`Commentaire`), the reason of a return or a delay (`Motif`, `Raison`)
and a round's kind (`Type de livraison`), unless it is the standard one, follow the scan's label in
brackets, in French whatever the language asked for. A reader of English gets the known ones in our
English (`COMMENTS` in [`language.ts`](language.ts)). The label alone gives the stage.

A delivery to the door names who took the parcel (`Nom du réceptionnaire`), as the courier typed it:
that is `signed_by`, except "BAL", the letterbox, which is the delivery note. Until the parcel is
delivered or waits at a pickup point, the delivery note is what the recipient last asked for
(`Instruction choisie`), such as a safe place; another day gives the estimate instead.

A checked `GEO/` parcel reference with an explicit German or Portuguese delivery
country proposes DPD Germany or DPD Portugal: Chronopost's European service runs
on the DPD network, which delivers there under its own name. The tracker asks
that adapter with the partner's number and returns its independent confirmation
for consumer routing. Other safe partner references remain available for
catalog-based confirmation. A reference
that repeats the skybill's own letters and digits, followed by a service code
and a check character, is Geopost's form of the same parcel and is dropped.
Conflicting references or countries do not select a partner. Master and child
identities remain separate.

## Limitations

Only the public page estimates delivery, and only while the parcel is on its way. The contact block an
office label can carry after a shop's town is discarded. A delivery against the Chrono Pass and a
collection name nobody. A shipment of several parcels gives each one's rank ("1/2") and the number of
the next, never all the numbers, so neither is told. The day the shipper asked for (`Jour de livraison
demandé`) is not an estimate: Chronopost delivers before it or after it.

## Testing

`npm run test:carriers:live -- carriers/chronopost` checks unknown-number handling.
Set `CHRONOPOST_TRACKING_NUMBER` outside Git to check positive retrieval and
HTTP recognition.
