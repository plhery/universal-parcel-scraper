# ECMS Express

The guest tracker returns parcel history and relayed last-mile scans through
`POST /brige/getTarcking` on `www.ecmsglobal.com`. Each request needs a fresh,
single-use sign: open `/brige/math/captcha/get/base64`, solve the arithmetic PNG,
then submit its answer to `/brige/math/captcha/check`.

The adapter uses the shared local OCR model with ECMS's image geometry and a
digit/plus/minus alphabet. It requires the optional `sharp` and `onnxruntime-web`
dependencies. One fresh challenge can recover an unreadable or rejected answer,
within the caller's budget. Repeated refusal stays a challenge, allowing enabled
universal providers to handle the miss. No browser, account or saved sign is needed.

ECMS can stop answering for hours, while a lookup normally takes about two seconds.
On the first try each request gets at most half of the time left, so one that hangs or
loses its connection leaves time for that fresh challenge. The three requests
(`challenge`, `check`, `history`) and the picture's reading (`solve`) are recorded as
steps of their own, so the logs show which one waited.

The response must repeat the complete ECMS identifier in its shipment summary
and every scan. The parser keeps the full event sequence, status codes, locations
and the delivering carrier. The sender's manifest (`EVENT_101`, `EVENT_104`) is data
reaching ECMS's station before the parcel, so it names no place. Its Chinese wording can name the
shop ("Amazon的发货预报已收到"), which is the sender. Merchant references and payment links are
discarded. ECMS's page adds seven days to the first scan at its station and shows that as the
estimated date; no carrier promises it, so it is left out.

ECMS's page shows the delivering carrier's number beside one scan, the one `ytoTracking` repeats,
and its name when `vendorConfig` has one. Lotte's and DPD Switzerland's parcels have no such name,
so the feed's (`source`) gives it. "UPS MI" is UPS Mail Innovations, whose barcode comes with the
recipient's ZIP code in front; the code is left out. Taiwan's "ACS" is not the Greek carrier of that
name and is left out, as are Maersk's B2C Europe and Hong Kong's feed, whose numbers no adapter reads.

ECMS names a country in full. A partner's relayed scan gives the destination's
two-letter code instead, also after a town it passes abroad ("Almere, BG" on a parcel
to Bulgaria). The code is left out when the town is a city of another country and
none of the destination's, so the place names the town alone. Narita's prefecture comes as "CK",
none of Japan's codes, and is left out, so the map finds the airport.

`operatorTime` with a nonzero `timeZone` encodes a facility wall clock as UTC components,
and the offset stays exactly as supplied, including fixed standard offsets in summer. ECMS
writes its own scans' wall clocks from their instant with the station's offset, so read at
that offset they land on the second the API records them, also where the offset is not the
place's civil one. Mexico is the exception: the offset of -5 stated there puts a landing an hour before
iMile's scan of it and an arrival at the station before the customs release, so those scans keep
their wall clock and their place dates them. A `timeZone` of zero marks a partner's relayed scans.
SpeedX's, MICOM's and MBS's give the instant: SpeedX's own copies state the same second with the
place's offset, and MBS's arrival notice falls on the minute the terminal's scan states with
Switzerland's. Read on the place's clock, a SpeedX scan would fall after ECMS recorded it
(`createDateTime`). Those scans carry the instant alone. The other feeds write their facility's wall
clock there, as Canada Post's, DPD Switzerland's, Lotte's and Poste Italiane's own scans show, so
their scans keep the wall clock and their place dates them. The API's ingestion clock is not a scan timestamp.

ECMS words a partner's scan by its own event. DPD Switzerland's arrivals at its depot come under
the event for the delivery round, so those keep DPD's wording. SpeedX's words say where the parcel
was left ("Delivered. Position: Front door"), so they stand in place of ECMS's and the place is the
delivery note. Taiwan's partner names the courier in its words for the round (派件人), which ECMS's own do not.

A flight row can give the flight's day alone at midnight sharp, recorded hours later; it keeps
that day. Most flight rows carry a clock, so the catalog does not mark ECMS as giving day-only
scans by design.

The US tracking page, `/en-us/tracking.html`, opens a parcel from `?number=`; the other
locales' pages still read `?orderNumber=`. Links in either form, and the former trackers'
links, name ECMS.

The former consignee and OMS trackers no longer supply guest history. The ESE
customer event API requires login, and freight tracking uses different references.

Run the live tests with `ECMS_EXPRESS_TRACKING_NUMBER` and optionally
`ECMS_EXPRESS_UNKNOWN_NUMBER` from an environment file outside the repository:

```sh
npm run test:carriers:live -- carriers/ecms-express/adapter.live.test.ts
```
