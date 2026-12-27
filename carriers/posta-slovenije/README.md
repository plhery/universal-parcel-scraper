# Pošta Slovenije

Tracks Pošta Slovenije items, its own and those other posts send to Slovenia, through the guest
lookup of its official MojaPošta app.

## How it works

The web tracker on `moja.posta.si/tracking` and the app ask the same service,
`GET https://moja.posta.si/api/v1/parcels/track/?TrackingNumber={number}`. The web tracker sends an
invisible reCAPTCHA token in `X-ReCaptchaResponse`; the app sends none, and the service answers a
client whose User-Agent names the app, `MojaPosta/{version} ({platform})`, without an account,
key, cookie or token. Other clients without a token are refused. The adapter sends the app's
User-Agent and no Content-Type, which the service would read as an empty JSON body and refuse; a
request that fails to reach Pošta Slovenije is sent once more within the budget.

The reply must name the whole requested number. A number the service does not know comes back
as HTTP 404 with a notice naming it, so it is not found; any other 404 is a transport failure. The
service's refusal and block pages are challenges, and other HTTP errors and malformed replies keep
their own failure kinds. Recognition uses the same lookup.

## Numbers

The adapter takes UPU S10 codes with a valid check digit and treats anything else as invalid
without a request. Detection names Pošta Slovenije for the EMS, parcel, registered and
tracked-letter items it issues: `C`, `E`, `L` or `R` first, `SI` last and a passing check digit.
Its tracker follows them abroad with the destination post's scans, as Slovenská pošta's follows
its own. Its other `SI` codes stay with the generic postal carrier, since the issuer of an S10
code does not establish who delivers it, and the low-confidence `posta-slovenije-s10` rule makes
preflight ask Pošta Slovenije about them.

## Notes

Each scan has a code of Pošta Slovenije's own, Slovenian and English wording, a detail line and,
after a failed delivery, the next step. The adapter maps the codes, keeps the code and reads the
English wording, else the Slovenian. A failed pickup whose next step sends the item back to its
sender is an exception. So are the movements and the round after it, and a delivery then reaches the sender, so
it reads as returned. The
service's record that it updated the item's status (`X`) moves nothing: it keeps the stage of the
scan before it, and the newest other scan decides.

Pošta Slovenije's own scans carry UTC instants. A foreign post's events reach it as UPU events
with that post's wall clock, which the service reads as Ljubljana time before labelling it UTC.
Such an event names a foreign office of exchange, or only the postcode of a post office on the
foreign side of the border. The adapter reads its wall clock in that country's zone, or keeps it
without an offset when the country has several zones or the reply does not tell which it is. An
office of exchange comes without a name, so its country is the scan's place; in a country of several
zones its code is, so its town tells the clock: USJFKA is by New York's JFK. The inward office's
country is the one the item is sent to. The app identity policy in [identity.ts](identity.ts) (`relabelledFrom: 'Europe/Ljubljana'`) lets such
an event take over the row stored under the Ljubljana reading, by wall clock, provider code and
location.

A scan's place is the post office's name and its number, a postcode; a post office abroad named only
by its postcode is placed in its country. The pickup point is the post office or parcel locker an
item waits at, or was collected from, with its address. An item not collected from its locker goes to
the post office of the scan's place, which that scan gives without an address. While an item waits at
a post office, posta.si's office finder gives the office's hours by its number
([offices.ts](offices.ts)): the week, and the days a remark names with shorter hours. An office with
a remark in other words has no hours, since that may limit them, and neither has a mobile post office,
whose hours are its stops'. The finder numbers the parcel lockers differently from the scans, so
a locker has none either. When the finder is slow or fails, the parcel is shown without them. The recipient a delivery names is the
receiver, and its signatory, else that recipient, is who signed for it. The reason of a failed
delivery stands in brackets after the scan's words, in Slovenian when the service gives no other. The
scan's note, a code of Pošta Slovenije's own, and the parcel's sender and recipient details and pickup
codes, which the guest lookup leaves empty, are not read.
A reply without scans is read from the item's own heading as a summary.

## Limitations

The service lists no forwarding scans between sorting centres, which some universal providers
relay. The reply has no delivery estimate or weight.

## Links

The tracker moved from `sledenje.posta.si` to the MojaPošta app, whose script reads a number from
`?trackingNumber=` on `moja.posta.si/tracking`. Partners still link the old one with `?tn=`: Packeta
does for the parcels it hands to Pošta Slovenije, and that link names the carrier.

## Live test

Set `POSTA_SLOVENIJE_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/posta-slovenije/adapter.live.test.ts`.
Optionally set `POSTA_SLOVENIJE_UNKNOWN_NUMBER` to check a number the service does not know.
