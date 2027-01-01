# bpost

Tracks parcel barcodes through the anonymous batch service used by bpost's
official frontend.

## How it works

One POST requests one barcode and returns minimized history
without a postcode. The single-item GET requires a postcode and can return a
missing-item error for a parcel the batch service knows.

## Notes

The returned item and search barcode must both match. Order references and
ambiguous results need an exact parcel barcode. Status comes from the newest
scan's English wording; pickup availability remains distinct from delivery.
Delivery to the sender is a return milestone; an ambiguous return delivery is
inconclusive. A post abroad can write its delivery to a pick-up point as "Item
delivered": once bpost says the addressee did not collect the item, or the post
abroad returns it unclaimed, that scan is the wait at the point. The post abroad's own sorting can come under bpost's line for a
return label's parcel after the delivery; a parcel bpost does not call a return
stays delivered. An item bpost lists without a scan yet, with its tracker showing
"Processing by bpost", is a known parcel without history, not a failed lookup.
A scan bpost gives no words in any language, where its tracker prints "No description
available", is left out; a parcel with that scan alone is known without history too.
The same cheap lookup lets carrier recognition resolve ambiguous
numeric barcodes; only the batch service's explicit absence reply is negative.
The [documented parcel prefixes](https://www.bpost.be/en/faq/what-does-barcode-look-and-where-can-i-find-it)
prioritize recognition while retaining numeric ambiguity. bpost documents its
eighteen- and twenty-four-digit barcodes only with those prefixes, so
recognition asks bpost about no other run of digits, and other runs of
twenty-four stay a suggestion.
bpost does not name a `U` barcode ending in `BE`: bpost issues those only to
clear customs and does not track them, so recognition does not ask bpost about them.
[Landmark Global](../landmark-global/README.md)'s tracker answers them.
bpost's licence plate, `JJBE`, a letter and eighteen digits, as on a
registered letter, selects bpost: every JJBE plate found so far, in bpost
tracking lookups archived by the Wayback Machine, was answered by bpost's
tracker, and no other carrier is known to issue the prefix. The longer plate
bpost's barcode page lists among its common parcel barcodes, the letter and
twenty-two digits, selects bpost too.
A national registered letter carries thirty digits, a GS1 string: `01`, the
registered-mail GTIN of the example on that page, `21` and a twelve-digit
serial. That GTIN selects bpost, whose tracker answers the whole string.

Scans on the way to a locker and at it name the locker `{{bboxRebrand}}`.
bpost's tracker puts there the name of the item's `bboxRebrandCategory` from
its translations, such as "bbox locker", and so does the adapter, in English.
An item available at the locker is ready for pickup. A locker out of order
sends the item to a pick-up point the next working day, which stays in transit.

The receiver's country code becomes `destination_country`. The sender's
barcode becomes `international_tracking_number` only when it is a valid S10
number other than the one searched, as on a parcel posted abroad. Asked by the sender's
barcode, bpost names its own, the `canonical_tracking_number`. When its tracker links a
partner's page for the delivery (`partnerDeliveryTrackingUrl`), that partner is the
`delivery_carrier`; the name "Bpack" there is bpost itself.

The estimate is the day the tracker shows for the parcel's step: "Scheduled delivery"
(`earliestAvailableTime`) on the way to a pick-up point, "Estimated delivery date"
(`expectedDeliveryTimeRange`) with its slot otherwise, whose second day counts only while
the parcel is being prepared.

Mail from abroad reaches bpost when a caller names it, a provider names it, or
a result gives Belgium as the destination of an S10 item. bpost answers under
the sending post's number, with the sender's side, customs at its international
depot and its own scans up to the delivery. A link on bpost.be with the number as
`itemCodes`, or as `itemCode` in the older tracker's address after the `#`, or to
the `etr/light` search on track.bpost.cloud, names bpost. Other pages of
track.bpost.cloud name no one: Landmark Global's portal there tracks the parcels
of every postal partner.

When an item from outside the EU owes import charges, bpost's "Payment required" is a customs step
that asks the recipient for the duties, and `import_charges` gives the sum: bpost's own fee
("CUSTOMS FORMALITIES BPOST") as `carrier_fee`, everything else as `customs`. They are unpaid while bpost's
`showPaymentRequired` is set and paid once its `customsPaymentStatus` says so. The shipper's data bpost
records again minutes later moves nothing: the item still waits for the payment. The day by which bpost
wants it, after which the item goes back to its sender (`customs.AdditionalDetails.PaymentDueDate`), is not read.

`signature_required` is the tracker's "Signature required", which it shows until the parcel is delivered.

Where a delivery's words say the parcel was left, the mailbox, a safe place or a neighbour, is the `delivery_note`.

bpost's own emails link the tracker with the barcode encrypted, as `itemCode2`.
Its API takes that code with `enc=true` and gives the barcode, which
[the shop link resolver](../../core/shopLinks/bpost.ts) reads.
The tracker's address opens a parcel only with its delivery postcode, as `postalCode` beside
`itemCode`, so the external link opens the form.

The reply's `deliveryPoint` is the pickup point or locker itself, apart from
the receiver: bpost's tracker shows it with opening hours and directions from
its own coordinates. While the parcel waits there, and once it is delivered
with bpost's active step saying it was picked up there (`PICKED_UP_IN_…`, which
the tracker shows as "Collected"), `pickup_point` is the point's name, then its
street and number, then postcode and town, in one language. It is the name
alone when the street or town is missing. A parcel delivered to the door has
none. The day the tracker words as "Available until" is the pickup deadline while the
parcel waits. The week the tracker prints under the point (`openingSchedules`) is `pickup_hours` until the
parcel is collected; a reply for a collected parcel no longer lists it.

## Limitations

bpost's tracker shows no place for a scan. The feed's location names are kept,
with the scan's country code after them, except `LCI` on the receipt of the
shipper's data and `PSM IN PARCELS`, `PSM AX BEUMER` or `TRI ISC NBX` on a sort, which
name no place and are left out. A sorting machine named after its town
(`GENT X Sector sorting`) gives the town. A partner's office is named by its code
and its country's name and code, `PTLISL Portugal PT`; its place gives the country once, after the code of an
office of exchange, which names the office's airport (`PTLISL, Portugal`), and
alone after any other code. A scan stored the earlier way keeps its row. Landmark Global's announcement of a parcel
from abroad can come with arrivals at the same minute, written with its data while
the parcel is still at the sender's end: they are notices on the announcement's
stage, without a place.

Scan clocks have no offsets. bpost's scans in Belgium are on Belgian time: the
reply also gives the item's creation as an instant (`key.tmmCreated`), and that
is the pre-advice scan's clock read on Brussels time (`key.created` has the same
digits as UTC). So a scan that names Belgium, and every scan of a national
parcel (departure country and receiver both Belgium) even where it names no
country, is read on Brussels time. So is a scan that names no place at all or a
country alone, and, on a parcel sent abroad, a scan in the destination country
that does not name the partner's office: these are bpost's own records of the
partner's steps. On a parcel delivered in Portugal they matched CTT's instants on
Brussels time, while the partner's scans relayed under its office, such as
`PTLISL Portugal PT`, kept Lisbon's wall clock. So does a scan under the code
of the partner's office of exchange alone, such as `HKHKGA`: it keeps the
office's wall clock, as bpost's own record of the same step, naming the country
alone, shows on Brussels time. Other scans keep their local digits, as
does a clock the change to summer time skips, and the provider's order is kept;
see [ROUTING.md](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md) for unresolved
history handling. Weight and dimensions have explicit units. The recipient's
name and address are read when the reply gives them; the sender's, the point's
code, delivery instructions and proof assets are not. The delivery time bpost lists for a delivered parcel has no
offset either, and bpost's own page prints it as it comes. For a receiver in
Belgium it is read on Brussels time as `delivered_at`; for one abroad it stays
empty.

## Testing

Run `npm run test:carriers:live -- carriers/bpost`.
Set `BPOST_TRACKING_NUMBER` outside the repository to check a real parcel.
