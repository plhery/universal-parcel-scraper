# Delhivery

Reads domestic parcel status and scans from the public consumer tracking feed.

## How it works

One GET with the website's Origin and Referer headers returns an identity-bound shipment.
It needs no merchant API token or account. An explicit invalid-or-old waybill response is
not-found; other empty replies remain schema failures.

Shared numeric waybill formats remain suggestions. HTTP recognition asks the same
feed and confirms Delhivery only when its identity-bound result contains shipment activity.

A thirteen- or fourteen-digit waybill is an account's series followed by a counter and a
check digit from 0 to 6, and no series starts with 0. Detection offers Delhivery only for
those, so a DPD parcel number starting with 0 or a number ending in 7, 8 or 9 is not asked
about. Delhivery does not document the check, and some series compute it differently, so
detection bounds only the last digit. DPD's fourteen digits and FAN Courier's thirteen still
fit, so recognition asks Delhivery beside the other carriers only for a lookup in India
(`servedCountryLookupsOnly`), and for any other only when a provider names Delhivery.

Meesho's parcels carry Delhivery waybills of sixteen digits that start with 149, as in a [label tool's
test](https://github.com/dev-soumyajit/level_desk/blob/0ffb80a61ce97e9fedb51f54001ac0438395cf46/tests/vendor.test.ts)
and a [returns tool's rules](https://github.com/pawanshukla500/return-youthnic/blob/9f10be922e4d379698451250427e0512c0822bd2/server/marketplace-rules.ts),
which also name the two links Meesho gives for them. Detection offers Delhivery for those under the same
terms. Other numbers of sixteen digits, a length DHL eCommerce and TNT share, are not offered.

## Notes

Future progress labels are excluded. Current status becomes a snapshot when no scan
reports it at the same instant; its timestamp is never assigned to an undated scan that
other scans could repeat. Anonymous tracking shows only the latest scan, undated, and the
status as a bare token ("IN_TRANSIT"). When a reply holds that one scan and nothing else, in
the status's stage and leg, the scan is the status: the snapshot takes its words and place.
Otherwise a token reads as its words, "Waiting pickup" for `WAITING_PICKUP`, which the status
map still classifies. The status's timestamp moves on while the parcel makes no new step, so a
snapshot read again can carry a later time than the lookup that first showed it.
The parcel app's identity policy then lets the placed snapshot take over the placeless row of
its stage stored at that instant.
Freight (B2B) replies date each reached milestone instead of its scans, and a pickup
milestone can have no scans. Such a milestone becomes an event of its own. Its date has
no year: it takes the year, no more than one before the status date, in which the day
falls on the weekday shown, or else stays as written. The delivered milestone dates the
delivery, since a freight status can date a later proof-of-delivery audit, and the
delivered status then adds no snapshot of its own, nor does a status in the stage of a milestone
dated at its minute: milestones show the minute and the status its seconds. Milestones past the current index are the
website's progress rail, except one dated no later than the status: a missed delivery takes
the index back from "Out for Delivery" to "On the Way", and the out-for-delivery milestone
it leaves keeps its date. A delivered milestone is never read past the index.
Once a shipment turns back, Delhivery relabels its "On the Way" milestone "Undelivered" at the
same date, which dates no delivery attempt: it reads as an exception. The parcel app's identity
policy lets a placeless milestone take over the placeless row at its instant, so the relabel
replaces the stored milestone instead of doubling it.
Calendar days and invalid date labels remain unresolved instead of becoming midnight scans.
The returned flow can still be moving. Its shipment status determines current progress: a movement
of a parcel sent back is the return under way, an exception, while a customer's own return, the
reverse flow, stays in transit. A replacement's status `PROD_REPLACED` stays while the collected product
travels on, so its remark tells the movement ("Vehicle Departed"). Return scans retain their leg, and sender delivery does not become
recipient delivery.
The parcel app's review (`statusMap`) reads the wording alone, so "Delivered" stays open there,
since the stored scan does not keep its leg.
A scan keeps Delhivery's remark in brackets after its label, "Pending (Consignee unavailable)", and the status its
`instructions`. "Pending" is a shipment waiting near its recipient; a remark that opens with "Delivery attempt
missed" or "Delivery unsuccessful", or that is one of the reasons Delhivery lists for a missed round, makes it a
failed round, a refusal or a damaged parcel an exception, and the current stage too when it is the reply's one scan.
The [list of
statuses](https://github.com/dhirajgiri3/Shipcrowd/blob/HEAD/docs/Resources/API/Courier/Delhivery/B2C/Delhivery_API_2.md)
in a copy of Delhivery's API documentation settles that "Dispatched" of a return pickup, type `PP`, is the courier
on the way to collect the parcel; the reasons are in a [seller tool's
table](https://github.com/spandan9898/somereference_trck/blob/HEAD/src/apps/delhivery/constant.js). The recipient's
name and street are read where a reply gives them, and the postcode and town of nearly every reply; a customer's own
return names the customer's town, which is not where it goes. The person on the round is the one its scan's remark
names. The LR number of a freight reply is the consignment's, `shipment_number`. The shop's reference is left out.

## Limitations

Anonymous tracking can expose only the latest undated scan; the website asks for login to
show more detail. The external link opens the parcel's page there, which tells its state without a
login; a waybill Delhivery does not know lands on the site's 404 page. It names no sender. The day of the reply's "Expected Delivery Date" is the
expected delivery until the parcel arrives or turns back, the day passes or its round misses; the part of the day beside it
("Evening") has no clock and is left out. Freight waybills come through the
same feed. A freight LR number is another identifier, which the website first resolves to
its waybill through a separate B2B service; the adapter accepts waybills only.

## Testing

`npm run test:carriers:live -- carriers/delhivery`. Set
`DELHIVERY_TRACKING_NUMBER` to check an authorized real parcel.
