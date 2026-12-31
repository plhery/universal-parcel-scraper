# DPD Poland

DPD Poland's public parcel history, for its thirteen-digit waybills ending in a
letter and for fourteen-digit DPD parcel numbers. Switzerland, Germany, France
and the United Kingdom have separate carrier ids.

## How it works

1. `direct`: a GET of `https://tracktrace.dpd.com.pl/EN/findParcel` opens an
   anonymous English session (`JSESSIONID`, with Cloudflare's `__cf_bm`) and
   checks the search form. A POST of the number to `/EN/findPackage` with
   `typ=1`, a parcel number search, returns the parcel block the page shows.
   A lookup whose `language` is Polish opens a Polish session at `/findParcel`
   and posts to `/findPackage`. No account, postcode or CAPTCHA is needed, and
   each lookup opens its own session.
2. `group`: a waybill the tracker has no trace of is asked of DPD's group-wide
   guest service, through Belgium's unit as for [DPD Ireland](../dpd-ie/README.md).
   The service holds some waybills the tracker, and its own links, say nothing
   of, and names the waybill whole as the parcel. Fourteen-digit parcel numbers
   are not asked there.

A fourteen-digit parcel whose newest scan is "Sent outside Poland" is then
asked of [Chronopost](../chronopost/README.md) under the same number, within
the `direct` step's budget. When Chronopost returns history, the result names
it as the delivery carrier, so the parcel is handed to Chronopost.

Any other fourteen-digit parcel sent outside Poland, and not yet delivered or
on its way back, is asked of DPD's group guest service, through Belgium's unit,
within the same budget. When it places the parcel at a French delivery depot,
the result names [DPD France](../dpd-fr/README.md) as the delivery carrier
under the same number.

A parcel readdressed to a new address goes on in this tracker under a new
number, which its last scan gives, and can be readdressed again. The `direct`
step follows it, within its budget, and gives one history under the number
asked; `delivery_tracking_number` holds the number the parcel now has. When the
new number's page can't be read, the history is marked `history_truncated`.

## Notes

- Thirteen digits and a letter is DPD Poland's own waybill, so detection
  selects it. Fourteen digits is shared with other DPD networks and carriers;
  detection suggests DPD Poland first for numbers starting with 130 to 136, its
  depots. Jadlog prints 1319 in Brazil, and other DPD networks the rest of 13,
  so those only list it among the others. Its tracker also holds parcels numbered
  from other depots, such as 03 and 05, so recognition asks it about any
  fourteen digits for a lookup in Poland, and elsewhere only once the others
  have missed.
- A number typed with the label's check character is looked up by its
  fourteen digits, as in [dpd](../dpd/README.md). Detection suggests DPD
  Poland first for that form too when the digits are in the same range and the
  character matches.
- Tracking links are `parcelDetails` pages on `tracktrace.dpd.com.pl` or
  `tt.dpd.com.pl`, with the number in `p1`. Archived links that name another
  search type in `typ` carry parcel numbers too, so `typ` is not read.
- The reply must name the requested package in its hidden package field, its
  Package field and its package list. A parcel of several packages lists them
  all, each with its own history: `piece_numbers` names them, and
  `shipment_number` is the number the page gives the parcel. A parcel sent on
  to a new address keeps the packages listed beside the number asked.
- The session keeps its language, English or Polish, and both pages give the
  same dates, times, depots and order of scans. A lookup whose `language` is
  Polish asks for Polish, any other for English; recognition reads English.
  The English wording is mapped whole in [status.ts](status.ts), and each
  Polish wording by the English the page gives the same scan. The Polish page
  tells a scan abroad apart where the English one words it as at home. A
  Polish page with a wording the map has no English for is asked for again in
  English, and stands if that fails. A scan stored in one language takes the
  other's wording in place: at its instant, a wording that translates the
  stored one identifies it. Changed columns, or a heading and columns in
  different languages, are a schema error.
- Mail, SMS and sent notifications are messages to the recipient: they keep
  the stage of the scan before them and never decide the status. The
  `statusMap` lists them as intentional gaps.
- A courier's collection accepts the parcel, unless an earlier scan already
  moved it, as at the pickup point where the sender dropped it off or in
  another DPD country; it is then a hand-over in transit. Its wording alone
  does not give its stage, so the `statusMap` answers unknown for it.
- A return travels back to the sender under a new parcel number, as "Parcel
  return" or, for a parcel sent abroad, "Return of an export shipment". The
  original parcel's history ends there as returned, and the return's number
  is not kept.
- "Return to the sender" starts the way back without a new number: the moves
  and rounds after it are the return under way, an exception, and a delivery
  is the parcel back with its sender. Moves scanned after a return that has a
  new number read the same way.
- A pickup point's intake is the wait for the recipient, except directly between two depot
  scans: the parcel then passes through the point and stays in transit. One that waits is
  dispatched to the point first.
- A pickup point's system can log its intake, or the end of the wait there,
  after the delivery: such a scan names no point, and the parcel stays
  delivered.
- "Sent outside Poland with new tracking number" names the destination country
  and the number the parcel has there: they are `destination_country` and
  `delivery_tracking_number`, with [Speedy](../speedy/README.md), DPD's network
  in Bulgaria, or [DPD Greece](../dpd-gr/README.md) as the delivery carrier
  until the parcel is delivered. The page still goes on with the scans abroad.
  The link under a plain "Sent outside Poland" is DPD's group page, the same
  for every country, so it names no destination.
- A description is the scan's first line. The line under a delivery names who
  took the parcel (`signed_by`), and the scan that puts a parcel at a pickup
  point links to the point, whose name and address give `pickup_point` for as
  long as the parcel waits there and once it is collected. The link holds DPD's id
  of the point (`dpck.pl/PL…`), by which the app service of
  [DPD Germany](../dpd-de/README.md) gives `pickup_hours` while the parcel waits. Some intakes have
  no link and no depot: nothing on the page then tells which point it is. Other
  lines, such as a return's number, are not kept. A row without wording, or
  whose first line reads as an email or markup, is left out.
- Rows have a date and a time without an offset. A row scanned by a Polish
  depot or pickup point is read in Polish time. Registration, collections
  without a depot and other countries' scans keep their local clock, and
  `delivered_at` needs a delivery row in Polish time.
- A depot's scan and the start of its round are placed in the depot's town, by
  the code the row shows. DPD publishes no list of these codes, so
  `DEPOT_TOWNS` holds the ones public parcels settle, and any other gives no
  place. A courier's collection, attempt or delivery names the depot they work
  from, which can be far from the door, and a pickup point can be in another
  town than its depot: those rows get no place. Nor do the notices, which show
  the head office.
- Only the page's no-trace answer naming the requested number, in English or
  in Polish, makes a parcel unknown, and for a waybill the guest service's
  not-found as well: its other failures leave the lookup inconclusive. A page
  naming another number is a schema error; any other reply, a redirect or a
  404 is inconclusive.
- The guest service gives each milestone once, at its newest date and without
  a place, so its answer is a truncated history. DPD Poland's map reads its
  codes as DPD's map does, with the same milestones left unmapped on purpose.
- DPD Poland's page goes on after "Sent outside Poland" with the destination
  network's scans for most parcels. For a parcel Chronopost delivers in
  France, the page can end at that scan while Chronopost holds later ones.
  The other DPD units hold none of them, and Chronopost has no record of a
  parcel it does not deliver, so its history is the evidence. Its failures
  and misses leave DPD Poland's result as it is.
- For a parcel DPD France delivers, the scans this page goes on with come
  through DPD's group service after DPD France's trace page has them,
  its delivery included. The trace page needs a browser, so DPD France is
  named for the handoff rather than asked here. The group service's country
  alone does not settle it before the delivery depot, since it can still be
  the sender's; its failures leave DPD Poland's result as it is.
- Recognition asks DPD Poland's tracker alone and knows a number when it
  returns history.

## Limitations

Reference, dispatch code and order number searches are not supported. The page
shows no estimate, sender or weight. It shows more of the parcel for the
recipient's postcode and a CAPTCHA, which are not sent. Apart from Chronopost
and DPD France, the destination country's own DPD tracker is named only for a
parcel given a new number there.

## Testing

```sh
DPD_PL_TRACKING_NUMBER=... DPD_PL_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/dpd-pl
```
