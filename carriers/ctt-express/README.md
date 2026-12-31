# CTT Express

Its former name, Tourline Express, is an alias. Tracks Spanish shipment references and complete package codes through the anonymous JSON route
used by the official public tracking app.

## How it works

One GET requests shipment history using the complete input. The returned shipment must match exactly and
its package code must be that of a package it holds, according to the carrier's
[label specification](https://transfer.cttexpress.com/IT/export/integra/Shipment_Number_Calculation_and_Package_Codes_of_CttExpress.pdf).
Package inputs retain their counter and must match the returned package exactly.
The public response contains only one package's scans, the first's for a shipment of
several, which cannot say the shipment is complete. The packages of such a shipment are
read one after another by their codes, the reference and a three-digit counter: the first
one still on its way stands for the shipment, and it is delivered once all are. A shipment
of more than six stays inconclusive. A package code reads its own package's scans.
Portuguese postal references use the universal providers.
In spells of about an hour, sometimes two in a row, CTT's tracker answers `Invalid token.` or `JWT
Token is required.` for every shipment, the official tracking page included: the token its own
server uses for the history service has lapsed or is missing. The tracking page sends the number
alone and holds no token, so there is none to fetch, keep or renew, and a number the tracker does
not know still gets the empty reply. The lookup reads once more at once, for the moment the server
renews its token, then is inconclusive with the reason `carrier_unavailable`; within a spell the
second read gets the same reply, and the parcel reads on a later poll or through the universal
providers. Any other error reply, which the tracking page shows as "Ha ocurrido un error", is
inconclusive too, with a fixed description that keeps recipient details out of diagnostics.
A body that is not JSON and a request that
fails to reach the service are read once more. The first read waits for four fifths of the lookup's budget: the tracker answers
some lookups only after ten seconds or more, and a second request after a timeout is as slow. A number with no shipment gets HTTP 200 with an empty body, which the
tracking page reads as a shipment it has not located; two empty reads in a row are not found.
Every code in CTT Express's [agency list](https://transfer.cttexpress.com/IT/export/integra/CANALREC.csv)
starts with `00`, so detection offers it a reference only when both its agency codes do. TIPSA
numbers share the agency, agency, counter layout, and TIPSA's agencies in provinces 01 to 09 start
with `00` too. Detection selects CTT Express when the origin agency, the second code, is in that
list or is `003018`, an agency the list leaves out though its parcels are CTT Express's. It
otherwise offers both carriers for recognition to settle; an agency added to the list since it was
copied into the rule is offered that way too.

## Notes

The feed provides ascending scans with explicit offsets. Histories are projected
newest first; unresolved newest clocks retain their place and local digits or
provider text. Pickup availability and returns in progress do not complete a
delivery. A parcel at a pickup point ("Disponible en Punto Collectt Express") has no shop to show:
the scan's `delivery_location` comes empty, and the tracking page names only the recipient's town. An explicit return start establishes the sender-bound leg across later
scans: a movement or a round there is the return under way, an exception, and a
completed delivery means returned. The outbound
estimate stays suppressed throughout the return. The portal's presentation rail
can fill in future milestones, so only actual scan rows are retained. Empty
histories, histories holding only customer service cases, token errors and
unbound error replies remain inconclusive. Calendar estimates retain their date-only precision
for active deliveries when they are no older than the latest dated scan. Pickup,
delivery, incidents and document holds suppress estimates. A rescheduled
delivery day replaces the committed one. The weight is the one measured in the
network, else the one the sender declared. A parcel that entered from another
postal network keeps that network's S10 number as its international number. CTT Portugal
tracks its own numbers, those ending in `PT`, so such a number also names CTT Portugal as the
delivery partner and the tracker asks it about the parcel. On such a parcel, the delivery steps
CTT Express relays from CTT Portugal (out for delivery, a failed attempt, the delivery and
availability at a pickup point, and the scan at CTT Portugal's operations centre when CTT
Express made none of its own) carry Lisbon's wall clock with Madrid's offset: CTT Portugal's
own rows of the same scans are an hour later to the second. Those steps are read on Lisbon's
clock. CTT Express writes them at CTT Portugal's whole second, at most a few milliseconds past
it, and dates its own scans to the millisecond, which tells them apart. Its own scans, before the
hand-over or on a parcel from Portugal it delivers in Spain, keep the instant it gives.
A delivery incident (1600) shows the reason the official app gives for it, the text of the
incident type in the reply. No contact with the recipient is a failed attempt, a delivery put off to
a new round or by a local holiday is in transit like 2400, and any other reason, or none, is an exception.
A new round planned (2400, "Nuevo reparto"), which the official widget groups with the round,
reads as in transit: the round itself (1500) follows an hour or more later.
The reason of a failed round (`incident_type_desc`) and the delivery's note (`delivery_comments`), in a scan's
`detail`, follow its label in brackets; the note of a delivery is also its `delivery_note`.
Customer service cases are not scans: they only give the recipient's name and address, and the last
case counts. Without one, `destin_contact_info` gives the street and town, and `destin_name`, which
every parcel has, the town alone.
Universal providers relay CTT Express's wording without its codes.
A rule scoped to CTT Express reads the depot hold, "Almacenado temporalmente", as the exception its
code 1700 is, and the providers' map leaves out a relayed case such as "Cambio nueva fecha de
entrega" as no scan. Other measurements, phone numbers and the sender's
reference are not read.

The feed names no place. Two codes tell where a parcel is, and `centres.ts` gives the
town of each. The number's second agency, in CTT Express's agency list, is the one the
parcel starts from: it places the first hub scan, except on a parcel from abroad, which
enters the network at another centre, and where CTT Portugal made that scan. Later hub
scans can be anywhere and stay without a place. A round carries its courier's code
(`event_courier_code`), whose first three digits are the province and the centre there.
No list pairs those digits with a centre: public parcels do, by the destination town,
which the agency list gives to one centre. A pickup, a failed attempt and a delivery
carry the code too, but their door can be tens of kilometres from the centre, so they
stay without a place. `event_agency_code` is the account's agency, not the scan's.

## Testing

Set `CTT_EXPRESS_TRACKING_NUMBER` to an authorized real Spanish reference and run
`npm run test:carriers:live -- carriers/ctt-express`.
