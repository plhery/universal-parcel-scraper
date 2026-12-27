# DHL eCommerce

DHL's webshop parcel division, formerly DHL Global Mail. German DHL Paket is
[dhl](../dhl/README.md). The national parcel networks have their own carriers:
[Benelux](../dhl-ecommerce-nl/README.md), [UK](../dhl-ecommerce-uk/README.md),
[Iberia](../dhl-ecommerce-es/README.md) and [Poland](../dhl-ecommerce-pl/README.md).

## Retrieval

The `direct` step posts one anonymous lookup to `api.dhlecs.com/webtrack/v4/tracking`,
the endpoint configured by [DHL Webtrack](https://webtrack.dhlglobalmail.com/).
It covers the Americas network, including its international parcels. Recognition
uses only this HTTP lookup so ambiguous numbers can reach DHL eCommerce early.

The `browser` step retains the global tracking page's `www.dhl.com/utapi` lookup
for shipments missing from Webtrack, histories Webtrack has not published,
interactive challenges, regional network or server failures, and Webtrack's other
refusals, such as a 404 from a moved endpoint. Webtrack misses do not establish that
DHL's global network has no shipment. Rate limits, malformed replies, cancellation
and spent budgets stop the lookup. Browser
lookups are serialized per instance.

Opt-in browser recognition goes straight to the global page after an inconclusive
HTTP check, such as a package Webtrack lists without history. It requires dated activity
and returns the history with its confirmation.

A USPS routing barcode opens with the recipient's ZIP code. Every lookup asks for the
package identifier after it instead, which Webtrack also tracks, and the result reports
that identifier as `canonical_tracking_number`. A barcode without a single identifier is
refused before any request.

Webtrack also finds a package by the shipper's own package id, which is unique only within
that shipper's account: a seven-digit number returned another shipper's parcel. Numbers
shorter than ten characters, below DHL's own identifiers, are refused before any request.
FlavorCloud, which ships shops' parcels abroad, gives them such an id: `FC`, ten digits and six
letters. Its page links it to DHL, so detection offers DHL eCommerce for the shape.

## Parsing

Webtrack must return one identified package matching the requested number or
alias. Its `trackedValue` binds an alias to that package, as DHL's own client
does; the alias can differ from all concrete shipment identifiers. UTAPI accepts
one `ecommerce` shipment from the exact requested response URL because it can
return a different customer-confirmation identifier.

Timestamps use explicit offsets, the event's country or an identified hub. Webtrack
also names each scan's clock: a US zone (`ET`, `CT`, `MT`, `PT`), a fixed
abbreviation such as `PDT`, an offset such as `+07`, or `LT` for the place's own
time. A US label holds at a US place or one that names no country; at a place in
another country the place's own zone holds, as for `LT`. At a hub or US state the
label is checked: a hub or one-zone state keeps its own clock, since Arizona stays
on standard time (except the Navajo Nation, read as the rest of the state) and
Hawaii has its own zone; a state split between zones must be one the label can name;
and an abbreviation's offset must be one the place's clock has on that date, which
also settles a repeated hour. A code shared by a state and a country, such as `CA`, is read as the state
when the label fits it. A clock that does not fit, falls in an hour a clock change
skips, or falls in one it repeats without an abbreviation, remains `local_time`, as
do other unresolved Webtrack clocks. A UTAPI wall clock without a zone, or in an hour
its place's clock change skips or repeats, also remains `local_time`; UTAPI clocks
with an offset beyond fourteen hours or otherwise malformed are omitted. Converted
instants use UTC. Scans keep each source's newest-first order unless every one has an
instant. The coarse status does not replace a more precise
latest scan. A delivery keeps DHL's words, and the name after "signed by" is `signed_by`.
Webtrack gives the place a delivery was left at beside the bare word, as its page shows in
brackets: it joins the wording, in the case USPS writes its own scan in ("Delivered, In/At
Mailbox"). On any other scan the same words follow DHL's in `original_description`, in brackets as on
the page, and on a problem they are the `waiting_reason`, as its page shows them. A scan told after the delivery, such as a customs clearance, leaves the delivery's
time in `delivered_at`. A parcel on its way back, or a dead letter, which can neither be
delivered nor go back, has no estimate.
The recipient's name and address become `receiver_name` and `receiver_address`, and the
country `destination_country`; customer references are excluded.

Webtrack also gives the product name, the weight in pounds, and the last-mile
partner with its own number for the parcel. The partner is named from the label
onwards, so it is reported only once a scan shows it has the parcel, with its
number when that differs from the one asked for. USPS's leg starts with a handover
or its acceptance. Webtrack can leave the handover out for a partner abroad, whose leg
also shows by the arrival in the destination country, a scan at its distribution center
or delivery facility, a delivery round or the delivery. `USPS` and `DAI_DIRECT` (DAI Post
in Australia) are Webtrack's own codes; another code is read with the partner link
beside it, as other partner names are. `MIRROR` means DHL delivers itself.

While a parcel is en route, Webtrack adds an `EN ROUTE` row without a place, stamped with the
time of each request. It is an echo of the status, not a scan, so it is skipped. The row it adds
with the destination country alone, minutes after a scan at the origin, is an announcement: it
keeps its time and loses its place. Webtrack can also list a scan twice under one event id, with
two spellings of its place, or with the country alone or no place on its local clock beside the
town on a zone's, whose copy can drop the seconds; one row is kept, with an instant and the
fuller place. The handover to the last-mile partner ("TENDERED TO DELIVERY SERVICE PROVIDER",
"HANDED OVER TO PARTNER CARRIER") is in transit, and so is USPS accepting the parcel after it.
USPS's scans that follow keep USPS's words, and a round they end reads as USPS's own map reads
it: an address USPS could not deliver to ("Insufficient Address") is a missed delivery, so DHL's
copy and USPS's row of one scan share a stage. USPS can also carry the first mile to DHL
eCommerce's facility: its receipt from the sender ("RECEIVED BY USPS") is the acceptance, and it
names no last-mile partner.

The parcel app's review asks the same wording rules (`statusMap`). A scan that only
UTAPI's status code staged stays open there, since the stored scan does not keep the code.

## Limitations

US parcels handed to USPS carry a USPS number, with or without the 420 routing
prefix. Detection offers DHL eCommerce next to USPS for the `9261` and `9361`
families and Webtrack's answer attributes the parcel.
`GM` numbers shorter than the sixteen to eighteen digits detection selects DHL eCommerce for
are DHL's too: its guide to tracking labels gives eCommerce IDs from ten characters, typically
starting with `GM`. Other carriers' generic rules fit eight to fifteen digits after two letters,
so detection only suggests DHL eCommerce first for them. A link to DHL's tracking pages on
`dhl.com` that holds one names DHL eCommerce, the only DHL network with such numbers.
Longer `GM` numbers, up to the thirty-nine characters the same guide allows, are a low
suggestion: Webtrack answers them, and no other carrier's rule fits.
A `GM` number can hold letters too: DHL's [tracking API](https://developer.dhl.com/api-reference/tracking)
calls the `GM` value a package ID the customer provides, and Webtrack answers such numbers. `GM`,
a digit and ten to thirty-seven letters and digits with a letter among them is a low suggestion.
So is `GM`, a letter and seventeen to thirty-six letters and digits with a digit among them: a
package ID of twenty characters can start with a letter, while shorter codes that do are left out.
A shipper's package ID of `8926` and eleven digits is a low suggestion: Webtrack answered one
from the United States to Canada, which FedEx's fifteen-digit rule had also fitted.
eBay International Shipping's `EEUS` numbers, with nine digits, the destination's country
code and a digit, are a low suggestion shared with [Asendia](../asendia/README.md): Webtrack
answers some and Asendia's tracker others. eBay's `ESUS` numbers are
[Easyship](../easyship/README.md) shipment ids.
S10 numbers starting `UU` and ending `DE` are a low suggestion too. The `U` range marks
letter-post items with goods and no customer tracking, and Deutsche Post's offices abroad,
such as DHL eCommerce's in Chicago, issue them under `DE`, so the series is not DHL
eCommerce's alone. Detection keeps the postal answer, and recognition asks Webtrack first.
DHL eCommerce Asia's shipment id is a low suggestion too: five capitals, the first two a country's code,
then twenty-six digits. A shop's email prints it as the tracking number and DHL eCommerce's own email as
the Shipment Id. Its prefix is the one DHL gives the shipper's account
([API credentials](https://support.aftership.com/en/shipping/articles/15380685-dhl-ecommerce-asia-api-credentials)),
and no other carrier's rule fits the shape. AU, three more capitals and nine digits is one from Australia,
a low suggestion as well: DHL eCommerce's tracker answers it. Other countries' codes with nine digits are left
out, as DSV's numbers have that shape in Europe.

Webtrack has regional coverage. The global route needs local Chromium because
UTAPI challenges direct requests; the page passes the challenge and repeats the
lookup. UTAPI's not-found reply ends the step as not found, and a shipment only
another DHL service carries, such as a DHL Paket parcel or a Deutsche Post item,
ends it as inconclusive with the reason `portal_not_found`: DHL eCommerce answered
that it holds no shipment under the number. Other error replies still end as a timeout. Sender names and estimates are
returned only when the chosen source publishes them.

## Testing

Run `npm run test:carriers:live -- carriers/dhl-ecommerce`. The synthetic HTTP
miss runs without credentials. Set `DHL_ECOMMERCE_TRACKING_NUMBER` outside the
repository to check an authorized Webtrack shipment.
