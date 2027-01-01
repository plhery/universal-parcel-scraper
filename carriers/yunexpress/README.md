# YunExpress

YunExpress's waybills are YT, or JM on some routes, followed by sixteen digits. Its tracker binds
both alike. Detection names YunExpress for YT numbers only, since no public JM sample is known
to test a rule against; the adapter takes a JM number a consumer routes to it, such as one a
universal provider names YunExpress for.

A YT waybill may go on with U and three digits. The tracker answers such a number as a waybill
of its own, by the whole number, so detection names YunExpress for it and the adapter asks for
it whole.

Its tracker also answers by the Aramex New Zealand `MX` label of a parcel YunExpress hands to
Aramex there: the reply names YunExpress's own waybill and gives the label as the last mile's
number. The adapter takes such a label a consumer routes to it, and binds it only to a reply
that gives it as the last mile's number beside a YT or JM waybill bound for New Zealand.
Detection keeps the label on Aramex New Zealand, and the answer names Aramex New Zealand as the
delivery partner under that label, so a parcel filed under Aramex New Zealand shows YunExpress's
scans as the leg before its own rather than as another carrier's parcel.

The tracker answers by some shippers' order numbers as well, `PN` and eleven digits, or `SO`, the
order's day in eight digits and six more: the reply names YunExpress's own waybill and gives the order
number beside it. The adapter takes such a number, binds it only to a reply that repeats it whole beside
a YT or JM waybill, and reports that waybill as `canonical_tracking_number`. These shapes are not
YunExpress's own, so detection only offers YunExpress for them and browser recognition asks the tracker
before a parcel is filed.

ETdropship, a dropshipping service, relabels YunExpress's waybills as ET and the same sixteen
digits: its tracker asks for the YT number in their place. Detection names YunExpress for these
labels, and the adapter asks the tracker for the YT waybill they stand for.

The adapter loads the official Yuntrack page and captures its tracking API
response. Plain HTTP is rejected by the site's request protection even with the
current public browser signature. The browser creates the request signature and
anonymous authorization header itself; the adapter retains no session material.
The local browser keeps ordinary resource loading because intercepted network
requests are rejected by the site's protection.
Its firewall now and then refuses the API call of a fresh browser and lets the next
one through, so the `retry` step opens the page once more in a new browser. At times it refuses every
browser's preflight, which leaves the call without an answer: the lookup ends there, since the browser is
shared with other carriers' lookups.

At times the tracker asks every visitor for a slide check before it answers: an HTTP 400 with its
code `1003`, or `1004` for an answer it does not take. The adapter does not answer that check. It
reports a challenge without a second browser, and after three refusals in a row its lookups leave the
page for half an hour at a time ([PageRest](../../core/runner/pageRest.ts)), so the providers answer at
once and one look now and then finds the tracker open again.

Configure a Chromium executable for local browser capture. When no local
executable is configured, the adapter can use a Trawl browser service that
includes the [Yuntrack capture hook](../../trawl/tracking-capture.mjs).
The hook checks the posted parcel and reads the browser's decoded API body.
Stock Trawl skips compressed bodies. Service capture is skipped when local
Chromium is configured.
The service replays a site's session at tier 2 only after a tier 3 page has saved one,
so the adapter allows tier 3. YunExpress's firewall often refuses the API call of that
fresh page, which still saves the session, so after such a refusal the adapter reads
once more.
An interactive verification there remains a challenge too.

The response's latest-event record supplies an offset for that exact scan.
Earlier scans often contain only local wall clocks, retained as `local_time`
in portal order. In France, when the reference is La Poste's, the scans
La Poste's sorting platforms relay ("Arrived at destination", "Handled by
local carrier", "Transport to delivery centre") come on UTC, newest or not:
the arrival La Poste dates 18:08:37+02:00 came as 16:08:37, and 14:21:33+01:00
in winter as 13:21:33. Read on Paris time, they showed twice beside La Poste's
own. The record states Paris's offset for them as well, but its delivery
office's scans keep the office's clock. Some platforms' one scan comes twice, as "Handled by local
carrier" at La Poste's second and as "Arrived at destination" with Paris's offset taken off once more, an
hour before it in winter and two in summer: that copy is left out.
CTT Express's rows, relayed for a parcel it delivers in Spain
or Portugal ("En Transito Internacional", "Delegación de tránsito"), come on UTC too, at the second its
own tracker gives, the first of them among China's rows; YunExpress's rows between them are on the
destination's clock. In Portugal, the steps CTT Express relays from CTT Portugal (the first
"Delegación destino", the round and the delivery) are on Lisbon's wall clock under Madrid's offset, as in
[CTT Express's own answer](../ctt-express/README.md): CTT Portugal's row of that arrival is an hour later, to the second. Evri's
rows, relayed for a parcel it delivers in the United Kingdom, come on UTC too, at the second its own tracker gives: in summer
an hour behind London's clock, on which YunExpress's own rows there stay. Storage timezone fields never supply scan offsets. China's
rows name only the country, so a row without a place on China's leg, up to the
flight out ("International flight has departed" or "Departed from AIRPORT"), is
dated on China's clock when the nearest row with a place, the older one first, is
in China, and on Hong Kong's or Thailand's when it is there: a departure given as the latest scan carries
+08:00, and read on the destination's clock the flight would land hours too
soon. The flight's arrival and the destination's import customs rows ("… - Import"
and the clearance's start, "Start Customs Clearence") that name no place, or only
the destination country, are on the clock of the airport the record says the
flight lands at: the feed lists the import clearance after the flight out, which
China's clock would put before it, and the start comes an hour before the
completion on the airport's clock. Customs rows that
name a town keep the town's clock, such as an import clearance started in
Chicago while the parcel is still in China; such a row lends its town to none of
China's rows, so the export clearance and the flight out listed after it stay on
China's clock. The destination's leg, after the flight in or the whole history of a
parcel sent within its destination country, is dated on the latest scan's
stated offset when none of its rows names a place: one partner relays it,
and the carrier's home clock would be China's. With no flight in listed, the
leg follows the hand-over to the last-mile carrier ("Shipment is in transit
to carrier"): GOFO's own scans give the instants of the "In Transit" rows
after it on GOFO's wall clocks, half a day after China's reading. A history
that lists neither starts the leg at GOFO's first "Arrived at GOFO …" facility
scan. Some partners state their
zone's standard offset in summer too, and the leg then shares the latest
scan's error. Reading such a leg on the destination's zone, when the
destination has one zone and the stated offset is its standard one in summer
time, waits for a public sample: archived pages keep the page shell, not the
tracking reply. J&T Express Australia's scans of a parcel bound for Australia
name a depot's code and keep their wall clocks, which the facade dates by the
depot or the scans around it: the latest-scan record labels one at a Brisbane
depot with Sydney's summer offset, and J&T's own instants are its wall clock on
Brisbane's, an hour later, so that label is left out. A history needs one of
J&T's own sentences for that: "Your parcel has been delivered." alone is any
carrier's. In a country of several clocks the record can also state another
zone's offset than the newest scan's place keeps: GMT-05:00 for a US last
mile's delivery in Illinois in winter put it before that carrier's
out-for-delivery there. When the stated offset puts the newest scan before the
nearest earlier scan with an instant, its own or its place's, and the place's
clock does not, the scan is dated on its place's clock; otherwise the stated
offset stands.
[`identity.ts`](identity.ts) lets such a row take over the one an app
stored for its wall clock under another offset, with the same place and wording.
Emile's scans of a parcel it delivers in Canada, relayed after the flight in, are
dated on Toronto's clock: Emile states Toronto's offset for each of them, in
Vancouver or Calgary too, and the latest-scan record does for the newest. Read
on their towns' clocks they would sit hours after Emile's own rows. The
reply is inconclusive when its latest summary does not match the first scan.
A shorter projection than the returned raw history is incomplete. An older row
with a place but no wording is skipped. Each row joins wording and place with
`----`; a dash given as the place is no place, and neither is the depot DPD's data
records ("Sender goods issue") name while the parcel is still in China, nor the destination
country DHL's pre-advice ("Shipment in transit to DHL") names before the flight out. The
pre-advice keeps that country's clock, the offset its latest-scan record states. The other
notices a last-mile carrier writes among China's rows keep that carrier's digits: DPD's data
record is on Germany's clock and Canada Post's on Toronto's, as the latest-scan record states
for them later on. The line's pickup at the sender's warehouse
("Pick up at shipper's warehouse") names the destination country too, and is on China's clock:
read on Chile's, it came after the operation hub's scans it precedes. A partner's place can give
its town twice ("MADRID, MADRID, ES"), which is read once, and the row takes over
the one an app stored with the repeat. DPD's rows in Estonia name who holds the parcel where its
place belongs ("In terminal", "At the courier", "In pickup point", "Delivered At the consignee"),
so they have no place.

GOFO's and CTT Express's "In Transit" rows end with the parcel's number in brackets, which is left out.

The downstream reference is retained for separate carrier confirmation. The
page's notes link to the last-mile carrier's site; that carrier becomes
`delivery_carrier` when the catalog knows the host and its own detection offers
the reference, because one brand's host can also serve regional networks the
catalog carrier does not cover. The link is often the carrier's home page, and can stand without its
scheme, as Israel Post's does. When the reply declares no reference, a
relayed row can link the partner's contact page with the partner's own
reference. That reference is the hand-off when the notes' carrier offers it,
else when detection gives it to one carrier alone and that carrier delivers in
the destination country. The feed relays the last-mile carrier's wording
without codes, so the status map also holds the partner lines seen there.
In Finland, the place of "DELIVERED_TO_LOCKER" is the street of the locker the parcel waits in, so it is
the `pickup_point`. The reply has no field for the point, so another last mile's is known only when its
sentence names it.

A last mile that sends the parcel back ("Returned (Unclaimed item)") moves it on with the words of
the way out: those scans are the way back, an exception as its start is, and the delivery that ends it
is the parcel returned. GOFO's return ("Return Initiated") reads so too, until GOFO gives it up as its
own map tells.
iMile's lines, which open with its centre in 【】, read as iMile's map reads them,
except a run that ended before it reached the parcel ("<Route not completed>"), which
tried no door and is a delay, as WanbExpress reads it. The parcel back at the station
("Back To DS.") after that run is no attempt either, and after the driver's failed
attempt it is that attempt told again.

The reply carries a weight without a unit and with placeholder values for some services, so it is
not read. The page's "Estimated delivery time" becomes the expected delivery, from its first day to
its last, until a newer scan passes it; no public sample shows one, so a date in another form than a
year, a month and a day is only named as unread. Notes that open beside a scan, a proof of
delivery's pictures and the history of a parcel sent again under a new number have places in the
page's script, and are not read: no public sample shows what they hold. A delivery of GOFO's can
carry coordinates, which are the recipient's door and not a facility: they are not told. Where its
words, or USPS's, say the parcel was left ("Delivered, Door/Yard") is the `delivery_note`. The
customer's order number only binds a lookup made by it and is never reported. The consignee's name
and address become `receiver_name` and `receiver_address`. A reply without the consignee gives the
name on its latest event.

Scan stages come from [status.ts](status.ts), which compares Yuntrack's wording
without case or repeated spaces. China's export declaration ("The country of origin
commences customs declaration."), written again after the airport scan, stays in transit as
its release does: customs is the destination's import clearance. The shared wording rules
read providers' copies of it the same way. A partner line that names a place or a reason,
such as a missed delivery's type or the depot a card left names, matches on its
fixed words, and Intelcom's lines match without the ":Normal Status" after them. "Delivered to local carrier" is the hand-over
to the destination's last-mile carrier, so it stays in transit, as does a
courier partner's acceptance; only the latest event's delivered code marks a
delivery. A relayed notice, such as a reminder that failed to send, gets no
stage, and the scan before it gives the status. DPD's "POD available" is one: it
follows a failed attempt as well as a delivery. "Handed over to the courier"
follows DHL Parcel Netherlands, which files it as out for delivery. DHL's "Loaded to
movement / tour vehicle" words a trunk run and the delivery round alike: the scan before it
tells the round, out for delivery ([loading.ts](../dhl/loading.ts)). A parcel its sender
brings to the origin facility has no pick-up scan, so that facility's arrival, when no
scan moved the parcel before it, is the acceptance.

After YunExpress hands a parcel to China Post, the feed relays China Post's
scans in Chinese. An arrival or a departure names its office in 【】 right
after the verb (`邮件到达【…】`, `邮件离开【…】，正在发往下一站`): the office
becomes the scan's place, in place of the city the feed gives, and leaves the
wording. An airline the feed gives as a place (邮政航空) is none, as in China
Post's own adapter. The scans show the English China Post's adapter gives its labels, and
stage as their Chinese. These scans are dated on China's clock wherever they happen: China Post
dates its own scans abroad on Beijing time. The destination post's own scans, from
the arrival in the country (到达寄达地) through import customs to the delivery, carry
that post's wall clock, as in China Post's adapter: they take the destination's
clock where it keeps one, else the scans around them date them. The latest-scan
record states China's offset for them too, so it is not read for them. A line with kana
or hangul is a partner's, and so is a Japanese courier's without them (`集荷`,
`輸送中`, `配達中`), which is on Japan's clock. Other clocks are dated on the feed's
places first. [`identity.ts`](identity.ts)
lets such a row take over the one stored with the office in its wording, in
Chinese or at the airline.

Run `npm run test:carriers:live -- carriers/yunexpress` with a
configured browser. Set `YUNEXPRESS_TRACKING_NUMBER` outside the repository to
check a real parcel.
