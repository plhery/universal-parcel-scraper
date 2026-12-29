# Austrian Post

Tracks domestic 22-digit numbers and S10 postal numbers, its own and those of
mail other posts send to Austria, through the public tracking website's
anonymous GraphQL read. It also takes the 24-digit EURODIS
barcode of a parcel it sends abroad through that network, which its tracker
follows to the partner that delivers it, and the fourteen-digit number of a
Hermes Austria parcel it delivers, which Hermes's tracker links to Austrian
Post's. A parcel it sends to Germany can carry a plate from DHL's number range,
`JJATA` and sixteen digits ([Paketda](https://www.paketda.de/news-oesterreich-20191002.html)),
which its tracker follows beside its own 22-digit number.

A sender that announces its parcels can have them found by its own reference
([Business Cockpit](https://assets.post.at/-/media/Dokumente/De/Hidden-Pages/Welcomebox/Business-Cockpit.pdf)).
The public read answers one, but names the parcel by Austrian Post's number alone, so nothing in the reply shows
that the reference was the one asked. The adapter therefore takes only the reference of a sender whose layout is
known, `ZOUS` and eleven digits, and gives the number of the reply as the canonical one. Detection does not suggest
Austrian Post for it: a caller or a provider names it.

## How it works

`direct` queries the public endpoint once and requires the returned item number
to match. Once a partner abroad takes a parcel over, the reply names it by the
partner's number, a EURODIS barcode or an S10 number, and keeps Austrian Post's
own as the original one, so either binds the reply; the adapter then reports the
partner's number as the canonical tracking number. A parcel for Germany can carry two
`JJATA` plates: asked for one, the reply can name it by the other beside Austrian
Post's own number, with the scans a provider gives for the plate asked, so that plate binds the
reply and stays the parcel's number. When a scan places a EURODIS parcel in Romania, the result also
names FAN Courier, the member EURODIS's tracker names there, with the barcode, which FAN's tracker
answers with the scans that follow. The optional Post account flow is unnecessary for public
history.

post.at's own page asks another public query, `shipment` on
`/sendungen/sv/graphql/public` with the header `X-Client-Type: postweb`. It
gives each scan as a wall clock to the minute ("26.09.2026 15:23 Uhr"), with no
offset, so the adapter keeps `einzelsendung`, whose timestamps state their
offset. Both word scans in German, or in English with `Accept-Language: en`;
the adapter asks in German.

A parcel that waits at a branch, a partner or a pickup station names it by a key
(`branchkey`). A second keyless read, of the directory the website's redirection
form uses (`branchservice/core/graphql`), gives that branch's name and address
as the pickup point; the history stands without it. While the parcel waits, `pickup_hours` are the
branch's week and the days it names by date, as around Christmas. A weekday left out is closed, as in
the directory's own line (`Mo-Fr 8:00-18:00`), and midnight to midnight is the whole day. A date
written so at a branch that closes every night leaves no hours, since it may be shut that day. The reply's own
`pickupInformation`, with the code and the last day, stays empty without an
account.

The public read keeps a daily call quota for each address, renewed at midnight
UTC. Once it is spent, the read answers HTTP 403 with the time left, and the
adapter reports a rate limit lasting until then. The catalog's `refresh` paces
a parcel's checks, and the asks for a parcel another carrier hands over, to
stay within it. post.at's own query still answers an address whose quota is
spent.

## Notes

Summary codes and scan codes use different vocabularies. A scan marked `IZ` can
describe completed delivery; its reason and wording determine the event stage.
A parcel left in a Post Empfangsbox, a receiving box the recipient opens, or in
a Poststation, is ready for collection, and the `IZ` scan of the recipient taking
it out is its delivery, as the page's summary has them. So is an `IZ` scan of the parcel handed
to the recipient ("an Empfänger∗in übergeben"), to a colleague at the delivery address
("an Kolleg∗in an Lieferadresse zugestellt") or at the address itself ("an Lieferadresse zugestellt"),
and of the parcel handed over at a logistics centre ("dem Empfänger übergeben/zum weiteren Transport
an den Empfänger übergeben").
Austrian Post publishes the [list of its events and reasons](https://secure.post.at/downloads/EventReasonList.xlsx?modal=0)
([parcel software page](https://www.post.at/en/g/c/parcel-shipping-software-for-business-clients)). It settles what a
reason means where the page's words are vaguer, as a failed round worded "Sendung in Zustellung", and which scans are
a problem, a customs request or a return; a wording seen on parcels keeps the reading their histories gave it. A return
stays a problem until the parcel is delivered again: post.at's
[help](https://www.post.at/en/p/c/helpful-information-item-status) says that such a delivery is the sender's.
A `BEI` scan is processing in a logistics centre, except the parcel's first
scan "Zum Transport erhalten", which the summary reads as accepted (`AN`).
A parcel sent abroad goes from the export hub's consolidation to a logistics
partner, whose processing and the breaking up of that dispatch (`TRA`) are
transit. The partner's notice that it keeps the parcel for its recipient to
collect (`RU`, reason `HS`) is ready for collection.
The summary `IZ` is the page's whole delivery phase: the round and what follows
it. The newest scan after a round says where the parcel is when the map reads it
as a missed delivery, a hold for collection or a parcel in transit again, as the
notice that it will be delivered on an appointment with the recipient (`RU`,
reason `TV`): the result follows that scan while the summary still reads in
delivery. A partner abroad can file a later scan under acceptance, as a parcel
station abroad taking the parcel in after the round (`ANI`, reason `PSP`), and
the summary falls back to accepted (`AN`): the result then follows the newest
scan past acceptance.
Timestamps carry explicit offsets, which are preserved, except on a partner's
scans abroad. A post or a EURODIS member reports them to the minute on its own
wall clock, and Austrian Post gives them Vienna's offset: beside the partner's
own scans, they came an hour late from Romania, Bulgaria and Lithuania and an hour early from
Britain. The adapter reads such a scan on the clock of the country it names, or,
without a place, of the sending post until the item arrives and of the
destination after that. A dispatch (`EXP`) at an office named by its UPU code
keeps its instant, which Romania's post confirms. The arrival, the round or the
delivery abroad names the destination country.

A scan place given
only as `PLZ` and a postcode, or as `PLZ` and a country code with or without
part of a postcode (`PLZ DE`), is the delivery area: the scan's place is that
postcode and country, without the word. The notice of a failed round pads its
postcode with two zeros, which are left out. A facility keeps its name and the
postcode after it. A partner's town or an office's UPU code after `PLZ` stands
without that word too, so that `ATVIEA` is told as Vienna; the network's name
(`PLZ Eurodis, Rumänien`) and `PLZ System` are no place, and the country after
them is. The app's scan-identity policy lets a scan stored without its
postcode, or with `PLZ` before it, keep its row, provided its instant, wording
and known stage agree.

Mail from abroad reaches Austrian Post when a caller names it, a provider names
it, or a result gives Austria as the destination of an S10 item. Its history
opens with the sending post's posting and dispatch as Austrian Post relays
them, staged by their wording, and a letter put through the letterbox is
delivered. Its customs scans, the declaration under way, a delay with its
reason, the item stored while an obstacle to the declaration stands and the
recipient's reply to it, are customs by their wording; for an obstacle the
page asks the recipient for the missing documents.

A scan can come without wording, or with the placeholder "unknown". The
tracking page lists it under its date and time alone, with no label from its
codes, so it keeps its code but gets no stage, and the status text comes from
the newest scan with wording. post.at's own query labels some of those by code
and reason, and the adapter gives them that label: `ANI` with reason `PSP` is
"Sendung an Paketstation im Ausland angenommen". A labelled scan keeps the
stage of the scan before it, since the label does not say whether the parcel
waits there or moves on. `IMP`
is the exception: its code alone is the arrival in the destination country,
so it is in transit with or without wording, unless the wording names a
return or a delivery round. Without wording it takes Austrian Post's own
wording for that arrival, "Sendung im Zielland angekommen", rather than leave
the host a blank step. A scan with neither wording nor a code is skipped.

The query also asks for the measured size, in whole centimetres. It never
asks for the shipper, which the public page shows only after sign-in, or
anything about the recipient.

The delivery estimate is read as the tracking page reads it. Its dates are
days on Vienna time, and its start and end times, which carry offsets, make a
window when they fall on those days. The page shows it only while the item
is accepted, in distribution or out for delivery, and not once the newest
scan gives a delay, a problem to resolve or a missed delivery. A later scan
than the estimate's end also drops it.

## Limitations

Twenty-two digits stay a low-confidence suggestion, since USPS's and Estafeta's
rules take that length too. Austrian Post's parcel numbers start with `10`,
which no other carrier's 22-digit samples do, so `austrian-post-4` lists it
first for them and recognition settles on it when several carriers answer.
`austrian-post-3` suggests Austrian Post for 24 digits at low confidence, beside
the other carriers whose rules take that length, so recognition can ask its
tracker. No public EURODIS barcode of an Austrian Post parcel has been found,
so the corpus holds a synthetic one. `austrian-post-5` names Austrian Post
for the `JJATA` plate: the plate's issuer is in its name, as in the national
posts' other `JJ` plates. No rule suggests Austrian Post for fourteen digits, which
Hermes Germany's and DPD's numbers share, so a Hermes number reaches it when
Hermes Austria's lookup hands the parcel over or the caller names Austrian
Post. Account-only delivery
options and recipient details are not retrieved. A shipment listed
without scans is a `NoHistoryError` and GraphQL errors are inconclusive;
either way another source can help.

## Testing

Set `AUSTRIAN_POST_TRACKING_NUMBER`, and optionally a Hermes Austria number as
`AUSTRIAN_POST_HERMES_NUMBER`, outside the repository, then run
`npm run test:carriers:live -- carriers/austrian-post`.
