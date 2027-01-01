# 4PX

The public tracking site sends an anonymous JSON request to its tracking API.
The adapter selects the exact requested parcel and keeps its newest-first scan
order, except that a release from customs is put after the arrival at the bonded
warehouse of the same second, which 4PX lists as the later one. Multi-package orders require separate parcel histories and fall back to
the providers.

Cainiao-style `LP` references ending in `CN` suggest 4PX without selecting it. One given without
its `CN` does too, when its thirteen digits start with 1 as 4PX's do, and the adapter asks with `CN`.
Its own numbers typed with `4XP` in front of the thirteen digits and `CN` are 4PX's, the
P and the X swapped: `four-px-swapped` names 4PX and the adapter asks with `4PX`.
The thirteen digits close with a GS1 check digit, which both rules ask for. Numbers from
4PX306 don't close with it, so a low rule without the check takes that series and recognition
asks 4PX, while a 4PX300 number whose digit fails stays a typo. A number typed without its last
N reads with it when the digit holds: 4PX's tracker answers only the whole number.
One with `4PX` typed twice in front reads with it once ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).
Emile's barcodes of `EM`, sixteen digits and `CA`, on parcels 4PX hands to Emile in Canada,
suggest 4PX beside [Emile](../emile/README.md): Emile's history names 4PX as the shipper,
and 4PX's feed holds the whole journey where Emile's holds the Canadian leg, so recognition
settles on 4PX when both know the number. Other shippers' parcels carry them too, so detection
prefers neither. Emile's twelve-digit barcodes stay Emile's.
References of `CN`, a six-digit date and eight digits are ones 4PX's tracker answers. The shape is
generic, so `four-px-dated` only suggests 4PX and recognition asks it.
An order that leaves one of 4PX's fulfilment warehouses has a number of its own: `OC`, the
customer's six-digit code, the day as `yyMMdd` and four digits, as
[4PX's API documentation](https://open.4px.com/apiInfo/detail?id=113) prints it.
4PX's tracker answers such a number with the journey and the courier. `four-px-outbound` takes the
shape only with a possible day, suggests 4PX and has recognition ask it.
HTTP recognition uses the same identity-bound feed to confirm matching shipment activity.

The portal displays each scan's `tkDateStr` with `tkTimezone`, an offset or,
for some partners' scans, a zone name. The adapter uses that pair because
`tkDate` carries different clock digits. A scan without a zone, or with a zone
name the clock database does not know, is retained as `local_time`, without an
invented instant. Four exceptions take the offset of 4PX's own facility scans.
"Order information has been transmitted to …": 4PX sends the partner the order
data when its facility measures the parcel and keeps the facility's clock for
it, but labels it with the partner's zone. So does its wait at the origin facility
for the line haul ("Waiting for pick up", `FPX_O_NM`), seconds after the measurement; USPS's label
under the same code keeps its office's zone. "Returned from overseas", 4PX's
record that a returned parcel is back in the country it left, comes without a
zone; on the destination's clock it would read hours after the reply listing it. On some lines 4PX
writes its own milestones, to the minute, on the facility's clock under the destination's zone,
even its departure from the origin airport and its pickups in Hong Kong: on a parcel to Saudi
Arabia the last-mile pickup and the line haul read hours after the replies that first listed
them. When the departure or a row placed in Hong Kong or China carries a zone other than the
facility's, 4PX's minute-stamped rows under that zone take the facility's offset, the flight's
estimates and loading without a code among them; a partner's scan with its seconds keeps its own. Those at a
town in Saudi Arabia, the last-mile pickup and the line haul, start from the courier's clock there taken for
UTC, three hours after Naqel's own scan of the same step, so they are read back on that clock. On lines whose
departure keeps the facility's zone, an arrival under the destination's zone reads on the destination's
clock. On a parcel to France, 4PX's
copies of La Poste's arrival and transit (arrived at destination, handled by
local carrier, transport to delivery centre, stamped to the second) carry La
Poste's UTC digits under Paris's offset, two hours before La Poste's own scans,
so they are read as UTC. The transport rows between La Poste's sites, to the
minute, and the copies of the delivery round show Paris's clock, also when 4PX's
own minute-stamped rows take the facility's. Parcels to France's overseas
departments and territories or to Monaco keep the stated offset: no 4PX copy
there has been compared with La Poste's own scans. Asendia Hong Kong's label and
manifest carry Asendia's UTC digits, as Yanwen relays them, under the
destination's offset: a label made as 4PX's facility measures the parcel reads
two hours before the measurement, at the same seconds. They are read as UTC.
USPS's "In transit to next facility" carries USPS's digits under Eastern time's offset, whatever facility the item left, and
the destination post's scans that Singapore Post relays keep that post's wall clock under Singapore's offset in 4PX's
copy as in [Singapore Post's own reply](../singapore-post/README.md). Both keep their wall clock alone, and the shared
result reads it on the clock of the facility left or of the country reached.
Swiss Post's notice that a letter will shortly be handed over comes with the sending
system's Beijing wall clock under Swiss Post's offset, and 4PX relays it with the same digits
and offset; it is read on Beijing's clock, as the [Swiss Post adapter](../swiss-post/README.md) reads it.
Some rows carry a fixed offset, the country's summer one, all winter: Canada Post's -04:00 from
Montréal to Burnaby, Evri's +01:00, DHL's and the arrival airport's +02:00, with the digits those
partners' own trackers give on the place's clock. A row under such an offset in winter keeps its
digits on its town's or airport's clock, or on the destination's when it names no place, and Canada
Post's notices on Ottawa's. 4PX's own row without a place on the way to Britain, Ireland or Portugal
keeps +01:00, the winter offset of its hubs in Belgium and Italy.
4PX can list a partner's scan twice, on the partner's clock and with UTC digits under
the same offset, the offset earlier at the same seconds: a partner's order made as the
facility measures the parcel reads one second after the measurement in the first, and
hours before the pickup in the second. The copy whose digits are its twin's UTC time is
left out; a scan without such a twin keeps its offset.

Event codes map to stages. `FPX_O_IR` and `FPX_O_IRI` relay whatever step a
partner reported, from a label to an arrival abroad, so their wording decides.
"Parcel arrival notified" is Helthjem's notice that the shop announced the parcel, a
label rather than an arrival.
A partner's transit scans relayed without a code are staged by their whole
wording. China Post's, in Chinese on a line it flies, read as its own map reads them: "【…】退回", its
exchange office sending the item back into China, is a problem. "Shipment received in … systems (not arrive in …)", whatever partner and
place it names, is that partner's pre-advice, read as transit once the parcel has
moved. A partner's "In transit" under the delivery code `FPX_D_SD` is a move
toward the office that delivers, days before the round, so it reads as in
transit. iMile's rows come under the same codes after its station's name and read as iMile's own:
a driver given the parcel is not a round yet, and the parcel back at the station is the failed
attempt, unless the driver's attempt before it says so already. 4PX's "Shipment picked up" (`FPX_C_SPLS`) is its pickup from the seller, an
acceptance; listed after its facility sent the parcel on to the partner ("Depart from facility
to service provider"), it is the partner collecting the parcel there, so it reads as transit.
A provider can relay that collection as "Pickup completed" or "Shipment picked"; rules scoped to 4PX
read both as transit, since elsewhere the same words can be the recipient's pickup.
4PX's "Return to customers." (`FPX_C_BTC`) hands the parcel back to the sender at the
origin, a return. The courier in China that carries it there then adds its scans, its delivery included
(`FPX_R_…`, `FPX_O_REA`): they stay the return until 4PX sends the parcel out again, and the courier's number is
left out, since its own history would end delivered. Notices that move nothing, such as NZ Post's customs data processed
(`FPX_I_DRR`), get no stage, so the scan
before keeps its stage. The clearance agent takes most parcels over from the airline hours after customs
released them (`FPX_M_CRSD` after `FPX_I_RCUK`): such a receipt is in transit, and in customs only without a
release before it. Other unknown codes stay unstaged. A partner's qualifier left after an
underscore at the end of a wording, as DPD's (`…_nabn`), is dropped. A
partner's pickup-shop record relayed in place of a wording (the shop's fields,
then `_store_type;pudo_id;pudo_name;…`) is no scan: its shop name and town are
the pickup point once the parcel is there, until it moves on. DPD names the shop at the missed delivery already. NZ Post's internal record, relayed with its event code first
("Cbin internal code only"), is no scan either and is left out, so it never
stands as the last status. Its parcel held at the depot until the recipient
contacts the branch ("Hldfr8 …"), which 4PX files under its in-transit code
(`FPX_M_IT`), reads as a problem, as the delivering partner's own copy does. Its
event codes ahead of a sentence ("Hldfr8", "Redel") are left out of the words.
Two rows relayed without a code are left out too: a partner's placeholder ("Common pracel status") and
GLS Spain's proof of delivery filed at its agency ("Pod anotado en dst").
GLS Spain's delivery row ends with who signed and their identity document: the
name is the signer and the document's number is left out. A row signed by a GLS
point (`PS`, its number and name) is the parcel waiting there, though 4PX files
it as delivered. A partner in China names the courier of the round in its sentence,
as `快递员 …(…) 正在为您派送`: name and phone are read until the parcel moves on.
A US partner's postcode that 4PX writes twice at the end of a place
(`…,CA,90058 90058`) is kept once.

The server reference can identify a delivery partner's tracking number. Shared
result normalization keeps only a USPS routing barcode's package number, never
the ZIP code before it.
The contact card names the last-mile provider and its website; the adapter
reports the catalog carrier both agree on, never the card's phone numbers, and
provider discovery confirms the operator separately. The feed also answers
partners' numbers, giving the asked number as the server reference and its own number as the
shipper's, which is `canonical_tracking_number`. Without a
card the adapter then names the number's owner, the one carrier detection
claims it for, and for a postal item only while the parcel leaves from the
issuing post's country: DHL for a `C…DE` number 4PX's German warehouse packs. A
provider naming 4PX for such a number names that owner too. The feed also answers 4PX's `OLS` references and its twelve-digit waybills. Detection
suggests 4PX for `OLS` and thirteen digits, a prefix no other carrier uses, which an
archived lookup and parcels in the app showed 4PX's tracker answering. It suggests 4PX for `FPX`, two
letters and ten digits too, 4PX's own code, which a parcel in the app showed its tracker
answering and aggregators naming 4PX for. Twelve
digits are shared by many carriers, so detection suggests 4PX only for the waybills
starting 311 that parcels in the app showed 4PX's own tracker answering, first even when
FedEx's check digit also passes, and recognition asks 4PX first for them.
The range moves on as 4PX issues waybills. The feed answers the
[GLS Spain](../gls-es/README.md) barcodes on 4PX's parcels to Spain too, `616873` and eight
digits, with GLS Spain's scans and without the postcode GLS Spain asks for, so detection
suggests 4PX first for them and recognition asks it. Items 4PX sends from China through
[Singapore Post](../singapore-post/README.md), `LF` or `LT` numbers ending in SG, are in 4PX's feed from its pickup on,
days before Singapore Post has them: the number stays Singapore Post's and 4PX is its origin, asked while
Singapore Post knows nothing of the item. The same holds for some of the parcels DHL delivers under `CM…DE`
numbers, the items Royal Mail delivers under `QP…GB` numbers and the parcels Poczta Polska delivers under
`PX` and ten digits: 4PX's tracker answered such numbers with its own leg from China. It also follows the Cainiao Express `DOFR…HD` numbers of parcels 4PX hands to
Cainiao Express in France, from the first mile; Cainiao answers them only once Cainiao
Express has the parcel, without 4PX's leg. Aggregators name 4PX "4PX Express" for those, and
that name is an alias, so their naming leads to this adapter, which still has to find the parcel.

Run `npm run test:carriers:live -- carriers/four-px`.
Set `FOUR_PX_TRACKING_NUMBER` outside the repository to check a real parcel.
