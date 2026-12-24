# OCS ANA Group

OCS (Overseas Courier Service) is the ANA group's international express courier, based in
Japan. Tracked through its history page, with the lookup its tracking form used to open for the
delivery company a waybill is handed to, and OCS China's lookup for a waybill that page does not
hold.

## How it works

1. `direct`: two requests at once, with no cookie, token, key or browser.
   - `GET https://webcsw.ocs.co.jp/csw/ECSWG0201R00003P.do?cwbno={number}` with
     `Accept-Language: en`, the history page, in English. Without that header it answers in
     Japanese. The answer rests on this page alone.
   - `GET https://www2.ocsworldwide.net/ExpTracking/cwbCheck.php?cwbno={number}`, the lookup
     the tracking form on OCS's site opened. Its reply is a refresh to where the waybill is
     tracked: OCS's history page, or the tracker of the Japanese delivery company it was
     handed to. It only names that company, so it gets three seconds, and a lookup that fails
     or takes longer names none. OCS took its tracking form off the lookup after a
     vulnerability notice, and its host stopped answering.
2. `retry`: the history page once more when it fails to reach OCS or hangs, with the lookup
   beside it. The first try gets half of the budget and the retry half of the rest, so OCS
   China's lookup fits in what is left.
3. `china`: OCS China's lookup, when the history page does not hold the waybill, or fails to
   reach OCS, hangs or is refused.
   - `POST https://www.ocschina.com/Home/QueryCwb` with the form body `numbers[]={number}`,
     `X-Requested-With: XMLHttpRequest` and OCS China's tracking page as `Referer`, the request
     the script of [that page](https://www.ocschina.com/Home/CargoTracking) sends. The page's
     slider check runs in the page alone; the lookup does not ask for it.
   - It holds a waybill shipped from China from the shipper's data entry, days before Japan's
     page shows its pickup. Japan's page, in English and with the hand-off, stays the answer
     whenever it holds the waybill.
   - OCS China's server sends its certificate without the intermediate, GeoTrust G2 TLS CN
     RSA4096 SHA256 2022 CA1, which Node does not fetch. The adapter trusts that intermediate
     for OCS China's requests alone.

- Both pages accept several comma-separated waybills. The adapter sends one whole waybill,
  and the summary and the detail must name it. A refresh for another waybill names no company.
- An unknown waybill is HTTP 200 with `No items were found for the search condition.` (its
  Japanese wording too), which is not found. Another message, such as a refused format, is
  inconclusive. A 404 or a redirect from the history page is a moved route.
- A summary with several shipments for one waybill is inconclusive.
- OCS China's reply holds an item per waybill asked, with its scans as a JSON string. Only rows
  naming the whole waybill count: rows about another waybill only, or several shipments under
  it, are inconclusive. A waybill it does not hold gets one row, `未查询到检查点`, which is not
  found. A reply that is not JSON is a browser check or a changed reply.
- OCS China only adds the waybills it holds. When Japan's page fails and OCS China does not hold
  the waybill, Japan's failure stands; when Japan's page does not hold it and OCS China fails, it
  is not found, so an outage in China or a renewed certificate leaves lookups as they were.
- Recognition makes the same requests over HTTP, OCS China's included. With no detection rule,
  preflight does not ask OCS.

## Hand-offs

OCS hands imports to a Japanese delivery company in Japan, usually Sagawa Express, which keeps
the waybill as its own slip number. While that company holds a waybill, the lookup refreshes
to its tracker with the number in the address; OCS's page still holds the waybill's history,
including the company's scans, but does not name the company. The adapter reads OCS's page in
every case and never the partner's tracker. When the refresh names Sagawa Express or Yamato
Transport with a number of their shape, it reports them as the delivery carrier and its
number. If OCS's page then does not hold the waybill, the result is that hand-off alone, in
transit and summary only, and OCS China is not asked. Any other destination names no partner.

## Notes

- Each scan's clock is a wall clock to the minute with no zone, OCS China's too. An import's
  history mixes stations abroad and in Japan, so the clocks stay `local_time`.
- A scan's wording is the activity, then its memo when it adds something, as
  `Arrived at Facility: Arrived at Service Center`. The activity stages the scan.
- The delivery company's own scans share one activity, `Status Updated by Delivery Contracted
  Company`, and carry their status in the memo, which stages them. Its pickup is in transit.
- The delivery memo runs the delivery company's slip number into its wording. Long digit runs
  and a clause naming who took the shipment are dropped.
- Shipper and receiver are written `CITY/COUNTRY`. The receiver's town and country are kept. The
  progress rail, piece count, item type and volumetric weight are not kept.
- OCS China's scans keep their Chinese wording. Each carries a checkpoint code, kept as the
  scan's code, which stages it, since one wording serves several codes. Its station is written
  country then city, `中国,深圳`, and read city first. Of its shipper's and receiver's places,
  only the receiver's town and country are kept.

## Limitations

- No estimated delivery or service, and no scan time as an instant.
- The page drops a shipment some time after delivery, which then reads as not found.
- The delivery company is named only when the lookup answers, and only while the company holds
  the waybill. Without the lookup, a waybill OCS's page does not hold reads as OCS China
  answers it.
- OCS China's lookup answers for waybills shipped from China, and names no delivery company
  and no weight.

## Numbers

OCS tracks a shipment by its waybill (CWB) number. Lookups archived from its tracker show
eleven-digit waybills for exports from Japan and twelve-digit waybills for imports into
Japan; the history page itself accepts eleven or twelve half-width digits. Most of them end
in an airline-style check digit (the leading digits modulo 7), as the numbers of Blue Dart,
Yamato and Sagawa do. Neither length points to OCS alone, so no rule claims them. The samples
and their sources are in [`numbers.json`](numbers.json).

## Links

The link opens OCS's history page for one waybill, the page the tracking link on OCS's home
page opens. It shows the history of a waybill a delivery company holds too.

## Testing

`npm run test:carriers:live -- carriers/ocs-ana`, with `OCS_ANA_TRACKING_NUMBER` and
optionally `OCS_ANA_UNKNOWN_NUMBER` set outside the repository. OCS China is asked for a public
sample unless `OCS_ANA_CHINA_NUMBER` names another waybill shipped from China.
