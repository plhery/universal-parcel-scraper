# SEUR

Tracks shipments through SEUR's public simplified lookup, by SEUR's
numbers, by a sender's twenty-two-digit reference or by twelve digits a provider
names SEUR for. Other references use universal providers.

## How it works

One JSON request uses the same simplified lookup as the consumer portal's
tracking links. It needs neither an anonymous session nor recipient details.
The returned search identifier must exactly match and have nonempty history.
A shipment of several pieces has one history there, worded for the shipment as a whole, and is
read as SEUR's page shows it. Nothing says whether its weight is one piece's, so it is left out.

## Notes

Current status follows the first native scan other than a delay notice. A
delay notice is no movement: the row keeps the stage of the scan before it. SEUR files
its two delay sentences under ever more codes of its EN DEMORA group, so the sentence
there marks a notice whatever its code. SEUR delays a shipment on its way, so a notice with no stage before it, at
times all SEUR lists, reads as in transit. So does one after a round, which came back without delivering. Only observed code, group and wording combinations are mapped,
so planned delivery or unfamiliar codes do not inherit an older terminal state.
Once SEUR has set the return, its origin facility receiving the parcel (SX001) starts the way back: SEUR words that trip
as it words the one to the recipient, so its scans are the return under way and its delivery the parcel returned. A day
agreed again before that, with a recipient who still collects the parcel, ends the return. SEUR can then list the
scans of that trip alone: such an answer tells of no return, and only a consumer that kept the earlier scans knows of it.
At a SEUR Pickup shop, LI569 says the parcel can soon be collected, with the details still to
come, so it reads as transit; LI574 or LI530 then makes it ready for pickup. Filed after the
arrival, the notice keeps the parcel ready. SEUR can record the hand-over to the shop as delivered:
with the shop's wait after it, that scan reads as transit. A Citibox locker
works the same way with LI589 and LI590, and the recipient's collection, LL040, is the delivery.
A collection from the sender has codes of its own. Booked, changed or taken on the courier's
round, it registers the shipment, and so does a collection that failed: the parcel is still
with the sender, so it is no delivery attempt. The collection made, or the sender's drop at a
SEUR Pickup point, is the acceptance. A collection booked after that, as from the point the
sender left the parcel at, keeps the stage the parcel had, and the current status follows the scan before it.
A code seen without its group takes the group of a code with the same wording. SEUR marks its scan clocks as UTC, but they
are Spanish wall clocks: DPD gives the same scans the same digits with Madrid's
offset. A scan names no place, and the lookup names no destination, while SEUR
also scans in the Canary Islands, an hour behind Madrid. No scan's zone is
known, so clocks remain local time; only a numeric offset makes an instant.
Unreadable clocks remain provider text. A delivery instant needs the current
delivered scan's own offset.

A delivery's label says who took the parcel or where it was collected, so it is kept; only the plain
"EL ENVÍO ESTÁ ENTREGADO." reads "Delivered". A scan's comment follows its label in brackets.
`receptor` is `signed_by`, or the person the label names ("ENTREGADO A UN VECINO"), and the
recipient's name is `receiver_name`. The comment on the delivery ("JOHN EXAMPLE, 2B") is also the
`delivery_note`, and the sender's name is `sender_name`. The sender's address, phone numbers, QR
codes, delivery PINs and driver coordinates are left out. Shipment weight uses the portal's kilogram label.

The lookup also finds a shipment by its sender's reference and names the
reference as the identifier searched. Some senders print a twenty-two-digit
reference as the tracking number: a date, read as year, day and month, then
fourteen digits. `seur-4` suggests SEUR for that layout and recognition asks
SEUR. APC Overnight's rule takes the same length with the month before the day,
so both are suggested when the day is twelve or less.

El Corte Inglés hands its orders to SEUR or to Paack under the same twenty-nine-digit order
number: `0010`, eleven digits and the order's date and time. SEUR's lookup finds the orders
SEUR delivers by it, and answers the others as unknown. El Corte Inglés issues the number, so
`seur-6` and Paack's rule only suggest the two carriers, and recognition asks SEUR, which needs
no postcode.

SEUR's twenty-one-digit shipment key opens with 0 and ends with its year, month and day. `seur-2`
suggests SEUR for that layout alone: other numbers of the length are mostly shops' order numbers.

A seven-digit number is the short expedition number inside that key. SEUR reuses it: about a
third of random seven-digit numbers find a recent shipment. Tracking accepts it, but recognition
only asks SEUR for its fourteen, twenty-one and twenty-two-digit numbers, so a seven-digit hit
never files someone else's number under SEUR. Fourteen digits are the DPD network's parcel numbers too: recognition asks SEUR about them
beside the other carriers for a lookup from Spain or Portugal, and from elsewhere once the others
miss them (`servedCountriesOnly`).

Universal providers name SEUR for some twelve-digit numbers, which its lookup also finds.
Tracking accepts them so the lookup can confirm the provider's naming. Twelve digits fit many
carriers' rules, so no rule suggests SEUR for them and recognition never asks it.

A pickup request's reference is `REC` and twelve digits, the `collectionRef` of SEUR's
business API. The public lookup searches it as it does a shipment's number, and a universal
provider shows SEUR's scans for one, from the collection on, so tracking takes it and can
confirm a provider naming SEUR. The published ones are old and answer as unknown numbers.
Readers enter one as their tracking number, and SEUR's lookup has confirmed such a parcel. No
other carrier prints `REC` and twelve digits, and a hit on SEUR's lookup is SEUR's own pickup,
so `seur-5` suggests SEUR for that layout and recognition asks SEUR. The rule stays low, since
a pickup reference may come before any parcel scan.

The page words four lookup errors alike, no shipment located under the identifier, which also
covers recent or out-of-range identifiers. They remain inconclusive, with the reason
`portal_not_found` so a consumer can tell them from an outage. Empty replies, redirects and generic HTTP errors are inconclusive
without a reason. The firewall's script page is a challenge, never a missing
parcel.

For up to two hours at a time the lookup gives that answer for the shipments it holds as well. The
error's message names SEUR's code, to learn whether such an outage has one of its own.

The public lookup drops a shipment about 15 days after its first scan, delivered or not, and then
gives that same answer: a parcel still under way by then goes on through the universal providers.

The lookup says that a parcel goes to a Pickup shop (`tipo_entrega` `SHOP`), never which one, so a
waiting parcel names no pickup point. The shop's name and address are in the shipment's detail
(`POST /miseur/backend/consultarEnvioLT`), which wants the delivery postcode
(`ERR_CNSPLI_005` without it, `ERR_CNSPLI_000` for another one). SEUR's form for it also asks for the
recipient's phone or e-mail, and the links in SEUR's messages hold all three encrypted.

Links to seur.com's home page, its `miseur/mis-envios` pages, in Spanish or
English, and its `livetracking` page name SEUR; its other pages name none.

## Testing

Set `SEUR_TRACKING_NUMBER` to an authorized reference and optionally
`SEUR_UNKNOWN_NUMBER` to a valid-looking unresolved identifier, then run
`npm run test:carriers:live -- carriers/seur`.
