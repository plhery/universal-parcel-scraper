# Team Global Express

Team Global Express, formerly Toll's Global Express business, carries parcels and freight across
Australia and New Zealand through the former Toll IPEC road network and the former Toll Priority
network. Tracked through MyTeamGE's quick search and the shipment page it opens, and in New
Zealand through NZ National Networks' Fast Tracker.

## How it works

1. `direct`: `GET https://www.myteamge.com/search-shipment` with the portlet fields MyTeamGE's
   track box sends and the number as `company` and `_searchportlet_WAR_searchportlet_shipmentReferences`.
   The HTML answer heads its rows with the term searched and how many shipments matched; each
   row carries the id its shipment page opens with. Then
   `GET https://www.myteamge.com/web/guest/shipment-details?consignmentId={id}`, whose script
   holds the shipment (`courierStopList`) and its scans (`eventsBeanList`) as JSON. A number of
   New Zealand's layout is first asked of Fast Tracker:
   `GET https://fasttracker.teamglobalexp.co.nz/fast-tracker.aspx?fasttracker_action=search&ConsignmentNumber={consignment}`,
   whose table has a row per item, `{consignment}-NN`, each linking its page by
   `?ConsignmentDetailId={id}`. Each item's page lists its scans. Only once Fast Tracker has no
   result is MyTeamGE asked. None of these needs a cookie, token, key or browser.
2. `retry`: one more attempt after a failed connection or a timeout. An HTTP status is never
   sent again.

- An unknown number gets the search's `0 shipments` answer, which the page reports as not found,
  and Fast Tracker's notice that names it. A shipment page without the shipment is
  inconclusive. A 404 or a redirect is a moved route.
- AWS's firewall answers HTTP 405 with a CAPTCHA after a burst of lookups, and the page then
  says the address made too many requests, so the adapter reports it as rate limited. A 403, a
  firewall action header or a challenge script is a browser check.
- The search must echo the number, and the row it uses must have the number as its shipment
  number, else among its references. The shipment page must name the same shipment and id.
  Several matching rows are inconclusive. A match through a reference reports the shipment's own
  number as the canonical one.
- The search also finds a shipment by an item's barcode, which its row does not show. The only
  row of such a search is used once the shipment page's scans name the number as one of their
  items (`itemId`); the shipment's own number is then the canonical one.
- Fast Tracker matches whole numbers only. Its notice must name the consignment asked, and each
  item row and page the consignment and the item.
- Recognition makes the same requests.

## Notes

- A scan's `dateTimeStamp` is the clock the page shows: the time where the scan happened, or
  Sydney's when the system does not know that zone, and it never says which. The clocks stay
  `local_time`. Item scans also carry an `aestEventDateTime`. Its name says Australian Eastern
  Standard Time, but during daylight saving it follows Sydney's summer clock, so no instant is
  derived from it.
- A scan's code stages it. The former IPEC network writes a scan type, `$$` and a reason
  (`1$$9`); the former Priority network a number, with a reason after `$$` on some. A code the
  map does not know falls to an attempted delivery the scan's exception names, then to the
  milestone MyTeamGE files the scan under, then to its wording.
- The shipment's milestone settles a delivery, a collection by the receiver or a cancellation.
  A partial delivery stays in transit.
- `IN SYSTEM` and `SERVICE ALERT APPROVAL` are a system and a desk, not places, so those scans
  have no location.
- Fast Tracker's scans carry a wording, a branch and New Zealand's wall clock, which is dated on
  New Zealand's time. Its wordings stage them. The items' scans are kept together, newest first;
  a consignment is delivered once every item read is, and until then stays in transit.
- Fast Tracker's sender, service, estimate, the items' weights, where they go (`receiver_address`) and
  the receiver who signed (`signed_by`) are kept. Where they came from, the references, truck and
  signature image are not.
- MyTeamGE's signatory and the receiver's suburb, state and country are kept, and the reason of a
  failed attempt follows the scan's wording in brackets. The references, item ids and the sender's
  suburb are not.
- The delivery page for JB Hi-Fi orders on `teamglobalexp.com/myparcel` is not used: it shows
  milestones without scans, alongside the recipient's name and address.

## Limitations

- MyTeamGE gives no offset timestamps and no delivery time as an instant.
- Fast Tracker opens a page per item, so a consignment of more than ten items is read by its
  first ten and its history is marked as cut.
- The search also matches references and card numbers that a row does not show. Unless the
  shipment page lists the number as an item, such a match is inconclusive.

## Numbers

Team Global Express tracks shipment, consignment and item numbers in MyTeamGE. Numbers seen in
reviews and archived lookups are thirteen digits, twelve digits, nine digits, or a four-character
sender prefix and six digits; deliveries for JB Hi-Fi also use other prefixes. New Zealand
consignments are a four-letter sender prefix and seven digits; their labels print five more digits,
which are cut before Fast Tracker is asked. All of these are shapes other carriers print: other
Australian carriers number parcels with four letters and six digits, and the digit runs are shared
widely. The twelve-digit numbers seen, Keke International's hand-over among them, end in the
remainder of the first eleven divided by seven, a check digit Sagawa's, Japan Post's and many other
carriers' numbers carry too. Its tracker answers those under `8162` that readers in China follow, so
`team-global-express-8162` offers Team Global Express first for them when that digit holds. A
low-confidence rule offers Team Global Express for the New Zealand layout, beside [Post
Haste](../post-haste/README.md), whose parcels app readers tracked share it, and leaves out a
container number's `U`, `J` or `Z` as the fourth letter. Item barcodes are SSCCs under Team Global
Express's GS1 company prefix `9352978`, as [Verified by
GS1](https://www.gs1.org/services/verified-by-gs1) lists it: `team-global-express-sscc` offers Team
Global Express first for them when the check digit holds, ahead of [UBI Smart
Parcel](../ubi-smart-parcel/README.md), whose tracker answers some of them too. A sender prefix of
`GO`, a digit and a letter is printed by no other carrier in the catalog, so
`team-global-express-go` offers Team Global Express for it, low, for readers in the countries it
serves first. Most sender prefixes reviews quote are four letters from `B`, as if given out in
order, and no other carrier's samples are; `team-global-express-b` offers them the same way. No rule
claims the others, so a lookup needs the carrier named. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

MyTeamGE reads a number from `externalSearchQuery` on `www.myteamge.com/`, and the delivery
page for JB Hi-Fi orders reads one from `shipmentID` on `teamglobalexp.com/myparcel`. Fast
Tracker reads one from `ConsignmentNumber` on `fasttracker.teamglobalexp.co.nz/fast-tracker.aspx`.
All appear in archived lookups.

## Testing

`npm run test:carriers:live -- carriers/team-global-express`, with
`TEAM_GLOBAL_EXPRESS_TRACKING_NUMBER`, `TEAM_GLOBAL_EXPRESS_NZ_TRACKING_NUMBER` and optionally
`TEAM_GLOBAL_EXPRESS_UNKNOWN_NUMBER` set outside the repository.
