# Take Send

Tracks Take Send's own numbers through the lookup of its Kingtrans K5 tracker.

Take Send is 泰嘉物流 (Shenzhen Taijia Logistics), a Shenzhen consolidator founded in 2009 whose
site is takesend.com. Most of its lines hand parcels to a post or express carrier under that
carrier's number; its own numbers appear on its lines to the United States, South Africa and
the Gulf.

## How it works

The tracker at `k5.takesend.com:8180` runs on the Kingtrans K5 forwarder platform over plain
HTTP. One bounded `POST /WebTrack?action=repeat` sends the form the page sends for one number
(`index`, `billid`, `isRepeat`, `language=en`). It needs no account, cookie or CAPTCHA and
answers XML. HTTP recognition uses the same lookup.

The reply holds one `track` whose `searchBillid` must be the whole number asked. A record carries
`transbillid` and its scans as `trackitem`, newest first. A number the tracker does not know
comes back echoed alone, without `transbillid` or scans; that echo is not found.

## Notes

Take Send's scans in China keep Beijing's wall clock. Its scans placed at another country's code,
from the flight's last stop to the destination's import clearance, keep that place's: read on
Beijing's, a parcel landed in the United States four hours after its last stop in Hong Kong, and
customs worked through the night. So do the airline's scans it places at an airport's code
("AMS"), which the airport's zone dates, and the delivering carrier's scans at a town abroad, named
in its own style ("New York NY USA", a town with its state and ZIP Code, "gb," before a Royal Mail
office): on Beijing's clock, an arrival in Virginia came thirteen hours before a copy of it stating
-05:00. After the landing, a town too small to be known by its name alone is looked for in the
destination country. A country with one clock dates them; the United States' wall clock is left to the
shared clock stage, which dates it by the town or on the destination's. So are the rows in English without a
place once a scan abroad came before them ("Arrived processing center"): they are the delivering
network's, and the same scans with their offset have the same digits. On a line China Post carries,
the tracker relays China Post's scans in Chinese, which China Post's map stages, and China Post copies
the destination post's own at that post's wall clock: Spain's arrival came seven hours before China
Post's own copy of it on Beijing's. The country such a scan names dates it, else the record's; China
Post writes the United States' on Beijing's clock. Poste Italiane's notice of the sender's data is on
Italy's clock, though the parcel is still in China: Poste's own tracker gives it at the same digits.
The rows another line's
tracker words, from "Parcel Data Received" to "accepted by delivery carrier", are on UTC: the first
came eight hours to the second before Take Send's own row, the last at the instant the delivering
carrier's tracker states with its offset. So are GOFO France's scans, copied in GOFO's English beside
its data row: GOFO's own tracker has each an hour later, on Paris time. UPS's scans name their place
in brackets behind the words
("Arrived at Facility[…, Germany]") and have UPS's own digits: they take that place and its clock, the
label's row too, dated while the parcel is still in China. The airline's
"Shipment Ready for Pick-up" is its cargo ready for the line's agent at the destination airport,
before customs: the parcel is still in transit. The tracker can list a flight's arrival before the
flight lands. A row dated after the read is no scan: it is kept as a planned step and its clock
named in `written_ahead`, so a universal provider's copy of it is set aside too. Take Send writes its
own name in the place column of its distribution-centre scans, and "null", "-" or "Linehaul Agent" in
others, which are no places, so those scans have no location. Scans are staged by their wording; a scan the map does not know takes the wording
classifier, and a record without one takes its `trackstatus` code, whose labels come from the
page's script.

The newest scan, when it is a delivery with an instant, gives `delivered_at`, and where the delivering
carrier's wording says it left the parcel is the `delivery_note`.

On the line to the United States, `transbillid` is YWE's number. A partner's number in
`transbillid` or `billid` is named as the delivery partner only when that partner's own rules
claim it whole at high confidence.

## Numbers

`TS` and thirteen digits, which begin with the date the parcel was registered. Take Send's
weekly delivery-time posts print them with most digits hidden, and no public page shows a whole
number, so the corpus holds a made-up number in that layout. HTTP recognition asks only for
numbers in that dated layout.

## Links

The tracker's `WebTrack?action=list&bills=` opens one number. It is plain HTTP, so the catalog
gives no portal link that would carry the number unencrypted.

## Live test

Set `TAKESEND_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/takesend/adapter.live.test.ts`.
Optionally set `TAKESEND_UNKNOWN_NUMBER` to check the not-found echo.
