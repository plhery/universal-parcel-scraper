# Freightways Global

The native adapter reads the public GoSweetSpot page at `track.fgmailconnect.co.nz/?id=…`.
It supports the verified single-parcel inbound import labels and their GSS/account aliases. The requested
reference, heading and separate tracking identities must agree. An `NZC` label's shipment must identify
FG International's customs and final-mile handover leg; a partner-only page is insufficient. DAI Post,
whose labels these imports carry, is suggested first for them, and recognition does not ask this page.

Imports labelled for Post Haste, `PHC` and nine digits, are read from the day the label is allocated
abroad, before the page shows a forwarding marker or a customs leg, and through Post Haste's delivery.
Post Haste's own lookup knows them only once they reach New Zealand, so recognition asks both and
takes this page's answer, which holds the whole journey, when both know the label. A lookup from another country asks neither. A label printed with the
sender's account number before `PHC`, the page's account alias, is suggested and asked about too;
the page answers it with the label, and Post Haste's lookup does not take it. A `GSS` alias, `GSS` and
fourteen digits, is asked about in New Zealand too. GoSweetSpot runs the page and numbers other
shippers' jobs the same way, such as domestic NZ Couriers tickets, so a job shown without an import
label is not this carrier's. Recognition reads a search that finds no shipment as unknown.

The barcode on a parcel is its label and two digits that count the parcel. The page finds only the label, so the
adapter asks for that and names it as the canonical number. No other carrier shares the longer layout, so
`freightways-global-parcel` suggests this page for both labels' barcodes and recognition asks it, beside New Zealand
Couriers or Post Haste; when both know the label, this page's longer history is taken.

All history rows are read, including the hidden parcel-detail rows used for identity checks.
Delivery photos are dropped from the scan they sit in. Customs-data notices are administrative. A scan's wording and place are kept as the page shows them,
up to a link; a scan is staged without the recipient, signatory or phone number its wording names, and the
signatory of a delivery, or who it says it was "Delivered to", is `signed_by`, a spot named there, such as the
letterbox, the `delivery_note`, and a recipient a scan names `receiver_name`; its time is
`delivered_at`. Every row is on the page's own New Zealand clock, the label's allocation
and the customs data it places at the sender's town abroad too: Yanwen and Techlink state the same rows at those
instants. The delivering courier's pickup follows customs and the hand-over to it, so it is transit, and so is its
scan at the rural hand-over point, though it opens with "Delivered.": the rural contractor delivers days later. Service duration
and the page's delivery date are not an ETA. The page's piece count and volume are not kept. Account links, per-parcel barcodes and freeform
references are omitted: these imported labels need sender-account context at NZ Couriers, so no
bare-number partner lookup is inferred. A `PHC` label is the exception: once a scan's Carrier column
names Post Haste, which knows the label from its pickup on, Post Haste is the delivery carrier. Empty
search results remain inconclusive because histories expire.

Retrieval uses the caller's transport, cancellation and aggregate budget, with one network-only
retry. The first read gets half of the budget and at least three seconds, which the page can take:
recognition's short budget halved would time out before the page answers. Enabled universal
providers remain available.

Run `FREIGHTWAYS_GLOBAL_TRACKING_NUMBER=… FREIGHTWAYS_GLOBAL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/freightways-global/adapter.live.test.ts` with private inputs.
