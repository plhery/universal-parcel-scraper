# ACS Courier

Tracks ACS Courier parcels in Greece and Cyprus through the search API behind ACS's own public
shipment search.

## How it works

ACS's Greek and Cypriot sites mount the same tracker, which asks
`https://api.acscourier.net/api/parcels/search/{number}`. The API wants the key the tracker's
page carries in its `#app-root` element as `publicToken`, sent as `X-Encrypted-Key`, and the
site's `Origin`. The adapter loads the [Cypriot English tracker](https://cyp.acscourier.net/en/quick-access/non-registered-users/track-and-trace/)
for the key, keeps it for a few minutes, and sends one GET per lookup. No account, cookie or
browser is needed. The page loads reCAPTCHA, but the parcel search does not send its token.

The key lives about six minutes. The API refuses an expired one with HTTP 406, as it refuses a
missing one; the `refresh` step then loads the page for a new key and asks once more. A fresh
key it refuses is a transport failure. Without the site's `Origin`, the API answers HTTP 404, so
a 404 is a refused request, not a missing parcel.

The API answers HTTP 429 now and then, to a search that comes half an hour after the last one
too, so asking less often does not help. It names no wait and answers the next search a moment
later. The `retry` step sends a throttled search once more after a second and a half, when the
wait and a search fit in the budget; throttled again, it stays rate limited.

The reply must hold exactly one parcel with the whole requested number. ACS answers every
number; one it does not know comes back without status or scans and with a "shipment not
found" note, which is not found. Blocked pages, HTTP errors and malformed replies keep their
own failure kinds. Recognition uses the same lookup.

## Numbers

ACS numbers are ten digits, as Trustpilot reviews and an aggregator page show, so other inputs
are invalid without a request. On every number seen, the last digit is the first
nine modulo 7, as on DHL Express waybills and Geniki Taxydromiki vouchers; the adapter does not
enforce it. Ten digits are shared with several carriers, so `acs-courier-1` only suggests ACS
for ten plain digits whose check holds. DHL Express's waybills carry the same check, so for a
lookup from Greece or Cyprus recognition asks ACS right after DHL Express, and a number both
know stays a choice: the check digit backs neither. Elsewhere ten digits are other carriers'
numbers, so recognition asks ACS only when a provider names it (`servedCountryLookupsOnly`). Speedy and DPD Romania name ACS and its
number when they hand it the receiving leg, as for parcels to Cyprus; ACS is asked only about a
ten-digit one.

## Notes

The adapter sends the Cypriot site's `X-Country: CY`, and `Accept-Language: en-US` for English
wording. Both sites get a shortened history, without branches, whose steps are sometimes dated by
day only. The parser also reads the full history, every scan with its branch. The hundreds of a
step's `controlPid` count the parcel's steps, so 600 is a delivery on one parcel and a wait at a
pickup point on another: the wording gives the stage, and the id only that of an unknown wording on
the first three steps.

The parcel's summary status settles a delivery, a return or a delivery problem. While it says
the parcel is on its way or awaiting resolution, the newest scan gives the stage, such as out for
delivery, waiting at a SmartPoint locker or a failed delivery. Messages to the recipient keep the
stage of the scan before them. "Delivery pending" is a failed attempt after a courier's round, as
the tracker gives it the reason the parcel was not delivered; without a round before it, it keeps
the stage before it. After "Returning to the sender", the scans are the way back and "Shipment
delivery" is the one to the sender, unless the summary says the recipient got the parcel.

ACS hands some parcels to Skroutz Last Mile, which then is the delivering carrier. The reply gives
no number for the parcel there.

Scan clocks are wall clocks without an offset; the tracker shows them in the viewer's own zone.
They stay local times. A pickup or delivery dated midnight exactly is a day without a clock.
The reply's expected delivery day, which the page does not show, is kept while the parcel
moves and the day has not passed.

The pickup point is the branch or SmartPoint locker the parcel waits at or was collected from: its
name, street, and postcode and town, from ACS's own list of points at
`https://api.acscourier.net/api/locators/branches`, which takes the search's key and `Origin`. The
list is about 4 MB of JSON, so it is asked only for such a parcel, never for recognition, and kept
for a day. A point is found by the code of the wait's own scan, whole. The scans before the wait do
not count: "At the delivery store" has the code of the branch that takes the parcel to the locker.
The shortened history leaves the code of a locker out and writes its street and town instead, in
Greek in English replies too, so the list is asked in Greek and the locker found by that whole line.
Lockers that share a line are used only when their address is the same. The list has no town of its
own; the town is the point's name without "ACS", as ACS's messages to recipients write it. Without
the list, or for a point it does not hold, the pickup point is what the history names. The list's
opening hours are not read.

The reply names the recipient and their address, masked. With a shortened history it masks both
whole, and gives the first and last letters of the name in `recipient`, which is read then. Each
scan's information, which the tracker shows beside it, can hold a masked signatory, the sender's name
or a delivery problem's reason. The adapter reads the recipient fields, the information on a delivery
as its signatory, on the pickup as the sender, whom the reply's `sender` masks, and on a failed
delivery as its reason after the scan's wording, unless it is an e-mail address. ACS's [web services
document](https://www.acscourier.net/media/syoaswsf/acs-web-services.pdf) lists the reasons with
their status and settles that a charge refused or unpaid and a parcel not accepted are a refusal
rather than a failed round, and that a parcel ordered to be collected at the office waits at the
branch of that scan. A parcel sent to a pickup point at the sender's request, a reason the document
does not list, is on its way there. The adapter reads none of the notes, which repeat the recipient,
the `sender` or branch phone fields, the progress rail or the summary delivery date.

## Limitations

The scan map comes from parcels within Greece: a scan it does not know, such as one only
Cypriot parcels get, keeps its wording without a stage.

## Live test

Set `ACS_COURIER_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/acs-courier/adapter.live.test.ts`.
Optionally set `ACS_COURIER_UNKNOWN_NUMBER` to check a not-found number.
