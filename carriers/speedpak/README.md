# SpeedPAK

Tracks Orange Connex SpeedPAK cross-border shipments through the public website's anonymous JSON endpoint.

## How it works

1. `direct`: POST one number and the English locale to the website's tracking service. The returned waybill must match the requested number before any history is retained. One announced and not scanned yet comes without a trace: SpeedPAK knows the number, and there is no history to show.

The carrier provides epoch timestamps for scans, so cross-border events keep their instants without imposing a China timezone. A partner's scan it relays under a zero offset keeps the partner's wall clock: PostNL's collection at the airport came an hour after PostNL's own feed puts it. Such a scan at a place in a country of one clock is read on that clock, and a row stored at the UTC reading takes the new instant. A parcel SpeedPAK hands to bpost is the exception: it relays bpost's scans, and La Poste's after them, under zero at their UTC instant, as La Poste's own times with their offsets show, so they keep the instant it gives.

Each scan is classified by its English wording, else by SpeedPAK's own Chinese label (`eventDescCn`). The label stays in SpeedPAK's vocabulary when the English text is the last-mile carrier's own wording, such as USPS's upper-case scans. The line naming the last-mile carrier and its reference is a notice by its own wording: SpeedPAK files it under 同步尾程供应商, its record of the carrier chosen, made at the second of a scan in the origin country days before the hand-over, and does not always send that label with it. It keeps the stage of the scan before it. The line is shown as "Delivery carrier: USPS", without the reference, which the result gives as the hand-off.

SpeedPAK can send its Chinese label as the English wording too, such as 货物运输中; the adapter shows its English. A scan's place is its city and country, but a partner's scan can give a country's code as its city and the destination as its country, before the parcel leaves for it: the code is where the scan happened, and it is the place. A departure for the destination country that gives no such code has no place: the country it names is where the parcel goes. The arrival in the country of destination, which PostNL's line places in the Netherlands, has the consignee's country as its place, as Spring GDS shows it; a reply that lists it at both places gives it once.

Labelled last-mile references, in English or Chinese, are retained for handoff discovery. A USPS routing barcode opens with the recipient's ZIP code, so the reference keeps only the package identifier after it (`wording.ts`); the identity policy in `identity.ts` lets a line stored with the barcode, or with any reference, take the line as shown. The named carrier is reported when the catalog knows it and its detection offers the reference. A bare brand names the brand's network that the reference fits: `DHL` on the parcels DHL Express carries from Japan names DHL Express for its waybill. Conflicting references do not select a partner. `delivered_at` is the newest scan's time when it is a delivery. Where that carrier's wording says it left the parcel, at the front door or on Evri's enclosed porch for instance, is the `delivery_note`.

Orange Connex tracking links (`orangeconnex.com`, `orangeconnex.cn`) name SpeedPAK only for a number its detection claims (`ownNumbersOnly`). Any other number they hold is detected on its own. The website reads one number from `trackingnumber`, in lower case.

## Limitations

Only SpeedPAK's 28-character `EE`, `EM`, `ES` and `EX` numbers are accepted, with 13 digits after the prefix: every sample has them, and a 28-letter token from a shop's click-tracking link has none. [eBay Japan](https://wwwcojp.ebay.com/speedpak/detail) names `EM` among its prefixes, and Orange Connex's tracker answers `EM` numbers of this shape. Older numbers expire within months. The postcode and town the parcel is sent to are `receiver_address`; the town is the buyer's own text, and one that holds a digit or a comma is left out. An arrival moved to the consignee's country keeps the instant read on the Dutch clock, so it is off by the difference where the two clocks differ, as in Portugal. An unknown status remains unmapped, and a missing scan timestamp stays unresolved.

## Testing

`SPEEDPAK_TRACKING_NUMBER=... npm run test:carriers:live -- carriers/speedpak`
