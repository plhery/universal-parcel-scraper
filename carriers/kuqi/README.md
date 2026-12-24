# Kuqi Supply Chain

Kuqi Supply Chain (库奇, SZKUQI on 17TRACK) is a Shenzhen forwarder that ships cross-border
e-commerce parcels and Amazon FBA freight from China to North America and Europe. Its site,
kuqi56.com, serves over HTTP only; its Track Order menu sends customers to its tenant page on
the ollogistic.com logistics platform, 618881.ollogistic.com, which serves over HTTPS.

## How it works

1. `direct`: one JSON post, as the tracking page at `https://618881.ollogistic.com/tracking` sends
   it, with no cookie, token or CAPTCHA: the number, in an array, to the platform's
   `business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync` with the tenant's branch id (4211).
2. `retry`: one more try when a request fails to reach the tracker or hangs.

[`ollogistic.ts`](ollogistic.ts) is the platform's reader, shared by every tenant in the catalog:

- A tenant's page learns its branch id and its firm's name from
  `business.logistic.mobi/api/Client/GetSysInfoByDomainPrefixAsync`, which reads the tenant's host from
  the `X-Tenant-Domain` header and the page's referer. Each adapter keeps the branch id its tenant
  lookup gave, so a lookup is one request.
- The lookup answers `code` 200 with one row per number. A number the tenant does not hold gets a row
  with `returnStatus` -1 and the message "单号不存在": that is not found. Any other `code` is a refusal,
  which is inconclusive, and a reply that names none of the number's order, waybill or transfer
  numbers is never read as another parcel.
- No number layout is published, so the adapter accepts what the lookup takes: 4 to 40 letters,
  digits, hyphens and underscores, with a digit.

## Notes

- Rows give a time without a zone: each keeps its wall clock in `local_time`. A time that comes with
  an offset is kept as that instant.
- Rows are staged by the shared wording rules. The waybill's state, as the tracking page sorts it
  (`wayBillStatus`, then `preWayBillStateType`), stages the parcel when no row is read, and a
  signed-for or returned state is kept over a row's wording; a voided waybill gets no stage from it.
- When the number asked is the order number, the waybill number is the canonical number.
- A row that names the courier, their phone, who signed or the pickup point fills those fields. The transfer
  number is the delivery carrier's when the reply's carrier issues such numbers and works in the destination.
- The origin, the parcel count and the page's messages are not read.

## Limitations

- The found reply is read as the platform's tracking page reads it, in its own script: no parcel on
  the platform has been seen found, so the fixture is synthetic and its wordings are not the firms'.
  The live check covers the endpoint and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a Kuqi waybill number, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page opens the number from its `code` parameter.

## Testing

Set `KUQI_TRACKING_NUMBER` (and `KUQI_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/kuqi`.
