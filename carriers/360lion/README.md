# 360Lion

Tracks 360Lion parcels by tracking number.

360Lion (纬狮物流), formerly Wish Global Logistics, is a Shenzhen operator of cross-border lines to
Latin America, delivering the last mile itself in Mexico. Its site is 360lion.com.

## How it works

`direct` reads the parcel from the service behind the public tracking page,
`toms.360lion.com/prod-api/toms/crossSite/oms/hawbcode/v2?codes=<number>`: no session, token or
browser.

The reply files the number under one of the page's groups (processing, pre-alert, in transit,
returned, delivered or not found) and lists its scans, newest first. Each scan has a code
(`WSD051`), 360Lion's English, the last mile's own wording, which the page shows, a country or
airport code and an icon naming its step on the page's route rail: hub, transport, airport,
customs, dispatch or delivered. A scan's description is the wording the page shows, and its
stage comes from its code, else from its rail step. Dispatch covers the whole last mile, so it
says in transit. The clearance's code (`CD01`) can also carry J&T Express Brazil's notice of the
parcel on its way and customs' release, which its wording tells and which say in transit, as the
code of the release (`CD02`) does, whose rail step is customs too.

The group decides where the parcel stands. A parcel in transit takes a later stage its newest
scan states, such as customs. "Pre-alert", 预警 in Chinese, can be an advance notice or a
warning, so it sets no stage: the scans decide, and a pre-alert parcel without a scan that
says where it stands is a schema error, which leaves it to the universal providers. In both cases the
scan gives the status text too: the card's own status calls a parcel waiting at a shop "Delivery
Exception". The page files a parcel out for delivery under no group, and the reply then names
none: its scans decide the stage, under the card's text. A delivery under a newer scan neither
its code nor its icon stages may have been undone, so it no longer sets the stage.

Each scan states its place's offset in hours, "-3" in Argentina and "+8" at Pudong. The page
shows the wall clock alone; the adapter reads the wall clock with that offset, and rejects a
scan without one.
A country code is read as the scan's place only when that country's clocks show the stated
offset: the reply can give a scan in China the destination's code, as on a domestic courier's
pickup at "+8" coded MX.
J&T Mexico's rows give no place and name their town in brackets before the wording ("【Town】Tu envío
ha llegado a…"). That town is the scan's place, in the destination country when its clocks show the
offset; the wording keeps it, as relayed J&T Mexico rows do elsewhere. 360Lion's English milestone
for the same step, a few seconds apart, stays as its own row.
A town the place's field names itself, as the operation hub's, is read too; its other codes are not.

The reply lists the parcel by its number, and must list the requested one.

The scan that takes the parcel out of 360Lion's hub names its last-mile number: J&T Express
Mexico's `JMX` waybill, J&T Express Brazil's `888…`, nine digits in Chile. The adapter gives it as
the delivery number, and the shared hand-off asks J&T about the first two.

## Numbers

Its waybills are WSH, the short name other trackers list it under, a two-letter destination, ten
digits and YQ. Archived lookups on its former tracker, buyers' complaints and the examples of other
tracking sites all show that layout, so detection reads it as 360Lion's at high confidence.

The tracker also answers for a destination country's two letters and ten digits. Detection offers
360Lion for AR and ten digits, the layout its parcels to Argentina carry, with a low rule that
Aramex's two letters and ten digits share, and recognition asks the tracker. Other countries'
letters stay unclaimed.

Parcels to Colombia can carry J&T Express Colombia's `JTC` waybill. The tracker answers some of them with its own scans
and files others as not found. J&T Colombia's rule claims the number, so 360Lion is listed among its `origins`.

Parcels to Mexico can carry J&T Express Mexico's `JMX` waybill, which 360Lion's scans name as
the last-mile number, and the tracker answers it with its own scans. J&T Mexico's rule claims
the number, so 360Lion is listed among its `origins`: it is asked while J&T Mexico's answer holds
only the label, and the hand-off proposes J&T Mexico.

## Limitations

The proof of delivery, the days in transit and the route rail's own position are never read,
though the page shows them.

A missing parcel is the not-found group for the requested number, without scans. An HTTP 404
is read as a moved service, never as a missing parcel. An error the service wraps in its own
code is a transport failure, or a rate limit when its message says the requests come too often.

## Links

The tracking page opens the number from its `trackNumber` parameter.

## Testing

`npm run test:carriers:live -- carriers/360lion`
