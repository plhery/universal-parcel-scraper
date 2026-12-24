# DTDC

Tracks DTDC shipments through the official MyDTDC consumer feed, and through DTDC's
tracking page when the feed fails.

## How it works

The MyDTDC feed comes first: one anonymous GET returns the current state and scan
history. The returned consignment must contain the requested booking reference or
waybill. Related forward and return scans stay on their own legs, and the current
state remains a separate dated snapshot when it is absent from the scan list.

When the feed fails, the adapter asks the tracking page on www.dtdc.com as its script
does. `GET /wp-json/custom/v1/generate-captcha` returns a key and a picture of six
capital letters and digits, sealed with AES-GCM under a key the page gives every visitor.
The shared text model reads the picture with a white margin, as the letters reach its
sides, and `POST /wp-json/custom/v1/captcha/validate` exchanges the answer for a token. A
refused or misread picture is replaced up to three times. `POST
/wp-json/custom/v1/tracking/pull-details` with the token in `X-DTDC-Track-Token` returns a
sealed payload for `POST /trackshipment`, whose page must name the requested waybill or
reference. The page keeps a copy of the history for each of its states; the active one
is read, with its current scan, since a delivery appears only there. Its clocks are India's.
The active state's title, "Delivery by Tuesday, 15 Dec", is the expected delivery until the parcel
arrives or a return starts. The page writes a scan's town in its label or line only, "Dispatched from PUNE" or
"Received at PUNE Processing Centre", which is the scan's place; the origin processing centre is in the town named
as the origin above the scans. The town, postcode and country named there as the destination are read, the sender's
postcode is not.
The page's "Shipment Details Not Found" notice, which repeats the number, is a missing
shipment; a web page in place of a JSON reply is not.

The feed can refuse every number with its generic failure for weeks, the web app's own
lookups included. Once it has refused three shipments in a row that the page then showed,
lookups go straight to the page for six hours and then ask the feed again, so its scan
locations and recipient's name return when it does. The rest is saved as an adapter hold, which a host that keeps
holds takes up after a restart.

Recognition asks DTDC only in the browser phase, about the shapes detection only suggests
for it, though the lookup opens no browser: the feed's generic failure cannot say a number
is unknown, and the page's picture takes longer than HTTP recognition's few seconds. A
number counts as DTDC's once the feed or the page shows its dated scans.

Return booking and movement read as the return under way, an exception, which is still
followed. Only delivery on the return leg completes the return; it does not set a recipient
delivery time.
The stored scan does not keep the status label the parser reads first, so the parcel
app's review (`statusMap`) stages a scan only when its wording is such a label or a line
the parser reads without one, and gives a delivery no stage there, since it is not asked
by the leg. The page's remarks, lines without a label, repeat a scan's line a minute
later: a centre receiving the parcel on its way or the way between two hubs, read
`in_transit`. The way between a hub and itself is shown as the way within it, and a line that
ends with its own clock without it. A remark "Undelivered due to" that gives no reason comes
before any round, so it is `in_transit` too; a round that failed has the label and the reason.
A booking's "Received at Origin Processing Center" comes with its label.

## Limitations

Some legacy consignments are unavailable in this feed. Its generic failure
message does not prove that a number is unknown. The recipient's name and address are read; the
sender's name, which nothing says is the shop's, their address, booking information and unlabelled
weight values are not.

Published legacy references can suggest DTDC without establishing that the
current feed retains their history. Detection keeps that distinction for legacy
waybills of one letter and eight digits: `N` waybills are selected, and the
other letters DTDC's former tracker is known to have answered are only
suggested. PalletOnline's order IDs share the `N` shape; DTDC, which prints far more of it,
stays selected, and an order ID reaches PalletOnline when it is filed or linked there. `A`
waybills are left out: one DTDC reply shows one, and a Day & Ross sample shares the shape. `W` waybills are left out too: DTDC's tracker answers them, but
GLS Canada's samples share the shape. Consignments of one letter and ten digits are suggested
only for the letters DTDC's tracker has answered. Other carriers, AJEX among them, print `A`
ones too, so DTDC is asked about them and not chosen; `Z` ones share Packeta's shape and stay
with Packeta.

DTDC's international consignments, `N` and eight digits, get the feed's generic
failure. DTDC Australia's open tracker, `GET www.dtdcaustralia.com.au/track_order/{number}`,
answers them from DTDC's international system. It matches the whole number in either case
and returns rows with a status, a free-text note and a place. When FedEx or DHL takes the
parcel abroad, a note names that carrier's label number and the partner's scans follow.
The adapter does not ask it: the reply does not repeat the number, the notes carry contact
addresses and staff names, and the clocks name no zone. Deliveries abroad fall in working
hours only when read as UTC.

The reader's link opens the tracking page with the waybill in `awb`: the page fills it in and leaves
the picture to the reader. MyDTDC opens on its home page, without a number.

A line "On its way between" two towns has no place. A return travels under its own waybill, which
the page links and the adapter does not follow: a centre's scan after `Return Initiated` stays an
exception until DTDC tries again. Pictures and lookups in quick succession get
HTTP 403, which stays a challenge.

## Testing

Set `DTDC_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/dtdc/adapter.live.test.ts`.
