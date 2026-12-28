# WanbExpress

Tracks WanbExpress's own parcel identifiers, `WNB`, two letters, ten digits and two letters (`YQ` on
most), through `tracking.wanbexpress.com`. The tracker matches some of them as the parcel's reference id
instead of its parcel id; matched whole, either binds. A parcel filed under
WanbExpress, as from its tracking link, can also be looked up by the Cainiao Express number
(`DOFR…HD` or `CNFR…HD`) WanbExpress relabels parcels to France with: its tracker finds the parcel
under it from the first scan in China, before Cainiao Express receives it. Recognition asks only
about the parcel identifier, since Cainiao's rules claim those numbers and most are not
WanbExpress's. A letter O typed among the identifier's digits reads as the zero the tracker knows,
and `WNBA` as `WNBAA`, the line of nearly every identifier ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).
The tracker refuses plain requests with its verification code, so a lookup starts in a private
Playwright browser configured with `WANBEXPRESS_BROWSER_WS_ENDPOINT`, then the optional TRAWL
service. Only without either does it make the direct HTTP request. HTTP recognition makes the
direct request and never starts a browser. The direct request names a language: the tracker
fails with HTTP 500 on fetch's default `Accept-Language: *`.

The private browser opens the blank form and uses its advertised passive V3 verification.
Use a browser and network accepted by the carrier, with the SDK's exact `playwright-core`
peer version. Keep the capability endpoint private; the [Royal Mail browser service](../royal-mail/README.md)
can also serve this adapter. Each lookup has an isolated context and bounded deadline.

The scoped browser helper observes tracking responses before opening the blank form,
which can advertise passive V3 verification. If the carrier refuses V3, the helper opens
the public deep link for checkbox V2 within the remaining budget. When V2 is selected,
the helper fills the number and presses Track before using TRAWL's
reCAPTCHA solver. It waits for the carrier's `/Home/CaptchaVerify` callback and the page's
repeated tracking request: Google's acceptance alone does not complete the lookup. V3 runs
only while the public page advertises it. CAPTCHA tokens, cookies and the rendered page
stay in the isolated context; the adapter reads only bounded responses for the complete
requested identifier.
A final rejection remains a challenge even when an earlier reply succeeded.

The tracking reply must name the requested parcel and identify a parcel-ID match, or for a
courier number the parcel's own courier number, matched whole. Reference matches stay
inconclusive. Only the explicit unknown-parcel envelope is
not-found. The reply's status (`Delivered`, `InTransit`, `OutForDelivery`) sets the parcel's
stage, but it calls the parcel in transit from the sorting centre's receipt, its acceptance: until
a scan moves the parcel further, the newest scan's stage stands.
Scans carry UTC instants; their display offsets are not applied a second time.
J&T Express Australia's, Hermes Germany's, Posti's and GOFO's scans are the exceptions. J&T hands them over on its
China clock (UTC+8), Hermes and Posti on UTC, and WanbExpress dates that wall clock as the row's own zone
(`TimeZone` 10, 1 or 2): J&T's and Posti's come two hours early, Hermes's an hour. On a parcel whose courier
number is J&T Australia's, a partner's row in one of J&T's sentences is read back on the China
clock, which matches J&T's own reply to the second. On one whose courier number is Hermes's, a
partner's row without a code is read back on UTC, which matches Hermes's own tracker and puts its
pre-advice at the second of the sorting centre's processing. So is a row WanbExpress codes whose
sentence names Hermes, such as its takeover at a depot. On a parcel to Finland whose courier number can
be Posti's, a partner's row in one of Posti's sentences ("The item is in sorting…") is read back on UTC,
at the second of Posti's own scan, and shown on Finland's clock. The partners' scans carry seconds;
the rows WanbExpress's agents enter, in Australia, are stamped to the whole minute, even the
handover in J&T's pickup sentence, which J&T's reply does not list, and keep their instant.
GOFO hands over its scans in the United States on Pacific time wherever they are, and WanbExpress dates
them on Eastern time, three hours early. On a parcel whose courier number is GOFO's there, a
partner's row dated on a US offset is read back on Pacific time, which matches GOFO's own tracker to
the second.
On a parcel CTT Express takes to Portugal, CTT Portugal's steps (its operations centre's receipt, a
round, a failed attempt, a pickup point's availability and the delivery) come with the offset [CTT Express](../ctt-express/README.md)
gives them, an hour early, and are read on Lisbon's clock as its own adapter reads them; they take
over the rows stored an hour earlier ([identity.ts](identity.ts)).
A scan's place is left out when it names the linehaul agent, a role, the system that wrote the
courier's label ("SYSTEM"), or only a country on order
data written before the parcel is handed over, such as a partner's note that the sender is still
preparing it, which names the destination.
The last-mile partner's scans, iMile's on a parcel to Germany, come in the partner's sentences
and mostly without a code: they take the stage iMile's map gives those sentences, except a run
that ended before it reached the parcel ("<Route not completed>"), which tried no door and is a
delay. The parcel back at the station ("Back To DS.") after the driver's failed attempt is that
attempt told again, a notice, and after such a run, in transit. So is the partner's note that the
recipient changed the delivery address, at the minute of a failed attempt. A sentence
other trackers relay word for word, such as a partner's announcement that the sender is still
preparing the parcel, takes the stage of the shared map (`SHARED_WORDINGS`). DHL's scans on a
parcel it delivers in Germany come in DHL's English, some with their UTF-8 read as Latin-1
upstream ("KÃ¶ln"), which the parser puts right. InPost's lines on a parcel to the UK come before
the sorting centre's receipt: the parcel on its way to InPost reads as registered, InPost's "We
have your parcel" as accepted, and its notes that the recipient's account settings apply
and on the locker they chose move nothing. WanbExpress files some lines from before the run under the run's code
(`LastMileDeliveryReady`): iMile naming the delivery associate, Relay's "Scheduled for
delivery", its route booked for a parcel in the UK, "Preparing for delivery" at GOFO's depot in the
Netherlands, minutes before its round, and Evri's parcel on its way to the courier, hours before the
local depot has it. Their words keep them in transit, as they do USPS's post office
taking a parcel in before the round, which WanbExpress files as waiting for collection.
The return codes go the other way: a scan that carries one is on the way back, whatever the partner's
sentence says, an exception until its words say the sender has the parcel: DHL's "delivered directly
from the parcel center" under `LastMileReturn` is the parcel back at the sender's warehouse, not the
recipient's delivery. The Italian last mile's scans keep their own codes after the return ("Back to
Sender for reason: …", "Back to sender in transit"): a move or a round after it is an exception and a
delivery the parcel returned, and the reply's summary no longer decides the stage.
Once WanbExpress has relabelled the parcel for its courier, the reply's metadata carries the
courier's number, which the tracker shows as `TrackingNo`, and the shipping service. The
tracker's last-mile panel names that service's courier from
`/Common/TrackLastMileCarrier?shippingServiceId=…&trackingNumber=…`, a plain request without
verification, which the adapter makes within the lookup's deadline after any retrieval path, also
for a parcel looked up by its courier's number. The courier is named only when the catalog knows
it and its rules fit the number; without the panel's answer the number stays unattributed. The
panel calls Cainiao Express's network in France "Cainiao France", a name the catalog does not
give Cainiao, whose home is China; on Cainiao's French home-delivery numbers it names Cainiao,
which carries on tracking the parcel after WanbExpress's last row, the hand-over to it.
The metadata's `ShippingAddress` is the recipient's address when it is text. Proofs of delivery
and photographs are not read.

Verification depends on the browser and its network. A datacenter network can be rejected by
both reCAPTCHA flows; enabled universal providers then take over. An accepted CAPTCHA alone
never establishes that tracking succeeded.

With `WANBEXPRESS_FALLBACK_PROXY_URL` set to an HTTP(S) proxy, such as a residential
connection, a lookup whose TRAWL read is refused makes one more read through it; the first read
leaves it half of the deadline. TRAWL carries the whole context through the proxy and never
falls back to its own address. Through the proxy the helper runs only the page's passive check
in a fresh context: it reuses no session and solves nothing, and a visible checkbox ends the
read as a challenge. Rate limits, failed transports, missing parcels and recognition stay off the
proxy. Each TRAWL read's step record names its route, `default` or `residential`, without the
proxy's address.

Set `WANBEXPRESS_TRACKING_NUMBER` and either `WANBEXPRESS_BROWSER_WS_ENDPOINT` or
`FLARESOLVERR_URL` outside the repository and run
`npm run test:carriers:live -- carriers/wanbexpress/adapter.live.test.ts`.
