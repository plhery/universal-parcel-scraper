# Quick Fort

Quick Fort (速丰捷运国际物流有限公司) is a Hong Kong forwarder that carries express, air and road
freight between mainland China, Hong Kong and abroad. Its site is www.quick-fort.com.

## Retrieval

One `direct` GET asks the tracker's order page, `/search_kuai_di/search/orderid/<number>` on
www.quick-fort.com, as the site's search does; no key, cookie, session or browser is needed. It
names Chinese as its language: the site answers HTTP 500 to a language it cannot read, such as
Node's default `*`. The page lists the order's rows, newest first, each with a date and a
sentence, as a timeline (a table on the site's earlier design), and names the number in its
search field, which the adapter checks. A result laid out neither way is a failure, not an order
without rows.

A number the tracker does not hold gets the site's notice that no order was found
(`未查询到对应订单`), with HTTP 200; that notice is the only not-found. Another notice, a block
page and a changed page keep their failure kinds.

## Certificate

www.quick-fort.com still sends a certificate that has expired, which Node refuses. The adapter
reads the tracker through
[trustingExpiredCertificate](../../core/transport/expiredCertificate.ts) with that certificate's
SHA-256 fingerprint: it is trusted past its expiry for this host only, and only while its chain
otherwise reaches one of Node's roots. A renewed certificate verifies as usual. A different expired
certificate fails as a transport error until its fingerprint replaces the one in
[adapter.ts](adapter.ts). The canary cannot read the site, so it lists the carrier without probing
it.

## Notes

- A history with more than 100 distinct scans returns the newest 100 and sets `history_truncated`.

- The rows relay the carrying network's scans in French or English. They have no codes, so the
  carrier's map reads each sentence, with any city, airport or country it names as an ellipsis. The shared classifier
  reads a sentence the map lacks, and an unread one leaves the row without a stage.
- Every row is on the tracker's own Hong Kong clock, wherever the scan was: 17TRACK dates the same
  rows on that clock, and a departure from Toronto then falls at night there.
- The rows of a German or Canadian leg are not read on the destination's clock either. In both
  histories the app has seen, each row comes a steady day or two after the one before, at any hour,
  as a timeline planned ahead would. On any clock some fall at night, such as a German delivery
  round starting at midnight on the tracker's clock.
- A row dated after the lookup is part of that plan, not a scan: the adapter holds it back until
  it is due, and a delivery dated ahead gives the expected day. The tracker has so far shown each
  row only once its time has come, so a row already due reads as a scan, except the delivery round
  and the delivery: as on JETSPEED's tracker, they stay steps written ahead whatever their clocks
  ([`written.ts`](../../core/result/written.ts)), and the parcel keeps the stage of its last scan.
- Some rows write a place before, within or after the sentence, with a region or country code and
  a postcode, which can precede the town in the same part: English rows name it after "in" or ", serving". The adapter takes it out of the
  sentence and keeps its names, codes and postcode as the row's place; "ALL" stands for an area not given and is left out. The rows that name a town alone, a
  town and "usa", a country or a place in brackets are JETSPEED's, read by
  [its reader](../jetspeed/row.ts): a town alone takes the state and country another row of the parcel gives it. The app's
  scan-identity policy lets such a row take over the one stored with the place still in its words. The English delivery row ends with the recipient's street and house number, which stay in its
  words and give the delivery address with the row's place.
- The destination country is the one a row names with the processing facility there, the warehouse
  the parcel goes to after its customs or, before those, the airport it lands at.

## Numbers

The parcels the app has seen carry QFT and twelve digits, and 17TRACK filed the first one's
whole history under Quick Fort. Quick Fort's tracker holds every such parcel the app has followed,
and no other carrier's numbers open with QFT, so `quick-fort-1` names it with high confidence. The
tracker takes any number of letters and digits, so the adapter sends one of 6 to 40.

## Links

Tracking links carry the number in the path of the order page.

## Testing

`npm run test:carriers:live -- carriers/quick-fort`, with `QUICK_FORT_TRACKING_NUMBER` and
optionally `QUICK_FORT_UNKNOWN_NUMBER` set outside the repository.
