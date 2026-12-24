# CUpost

CUpost (CU 편의점택배) is the parcel service of CU convenience stores in South Korea, run by BGF
Networks. Parcels are sent and collected at CU stores: domestic parcels, next-day delivery
(CU내일보장택배), a low-cost service from one CU store to another (CU반값택배), collection from
home, international express and online orders sent to a store for pickup. Tracked through the
result page of the tracking form on cupost.co.kr.

## How it works

`direct`: one `GET https://www.cupost.co.kr/postbox/delivery/allResult.cupost?invoice_no={number}`,
the page the tracking form on `cupost.co.kr/postbox/delivery/all.cupost` opens for every service.
The server draws the answer into the page; no cookie, session, token, browser or CAPTCHA is needed.

- A parcel's header prints its number, which must be the number asked: a page for another number
  is indeterminate.
- The page's message 배송조회 결과가 없습니다, which prints no number, is a number the tracker has
  no parcel under: not found. Older waybills it no longer keeps get the same answer.
- A redirect or a missing route is a moved page, a bot check is a challenge, and any other page,
  the search form included, is a schema failure.
- A parcel shown without a scan or an acceptance clock is no history, with the reason `listed`.
- Recognition makes the same request.

## Network access

The tracking host does not answer European or American networks; it answers Korean egress.
Consumers elsewhere supply an appropriately routed `fetcher` through the adapter environment;
proxy credentials stay with the consumer. A routed read can be slow, so the default budget is
twenty seconds, and a timeout stays a transport failure.

## Notes

- Scans give a day and a time, to the second or to the minute, on Seoul's wall clock without an
  offset. Each keeps it in `local_time`, and the catalog's Seoul clock dates it.
- The header shows the parcel's acceptance at the store: its clock to the minute and the store,
  which CUpost's older result page labelled 접수일자, 접수시간 and 점포명. It becomes the oldest
  scan, worded 접수완료 after the first of the four steps the page draws, with the store as its
  place unless the page masks it.
- While the delivering network keeps its history, the page relays that network's scans with their
  terminal or branch, oldest first. Afterwards it shows CUpost's own summary, 택배집하, 배송중 and
  배송완료, newest first and without places. The adapter sorts both by clock, newest first.
- [`status.ts`](status.ts) stages a scan by its step name; the page gives no code. When the newest
  scan's name is not in the map, the parcel takes the stage of CUpost's own status in the header,
  one of the four steps 접수완료, 배송중, 배송출발 and 배송완료.
- The badge, 국내택배 for domestic and home delivery, is the service name.
- The sender's and recipient's names are read as the header masks them; it drops them some time
  after the delivery. The goods, the payment and the phone beside a place are not read. A place that
  holds a masked name or names a driver is dropped.

## Limitations

- No delivery estimate, weight or proof of delivery.
- No delivery carrier. Domestic parcels travelled with CJ Logistics under the same number, and
  CUpost's older domestic page framed CJ's tracker for them; CUpost's services now travel with
  Lotte Global Logistics. The page names neither.
- Replies seen are domestic parcels. Other services are read through the same list markup; a page
  that draws them otherwise is a schema failure.

## Numbers

Invoice numbers are digits. The tracking form asks for at least eleven, and older domestic
waybills have ten; the adapter takes ten to thirteen. Digit runs of these lengths are printed by
many Korean carriers, so there is no rule: a caller names CUpost or pastes its link. The samples
and their sources are in [`numbers.json`](numbers.json).

## Links

Tracking links carry the number as `invoice_no` on the result page for all services,
`allResult.cupost`, or on the older domestic one, `localResult.cupost`. The library reads the
number from both; the older page no longer answers, so the adapter opens the newer one.

## Testing

Set `CUPOST_TRACKING_NUMBER`, optionally `CUPOST_UNKNOWN_NUMBER`, and `CUPOST_PROXY_URL`, a proxy
with Korean egress, outside Git, then run:

```sh
npm run test:carriers:live -- carriers/cupost
```
