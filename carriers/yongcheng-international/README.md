# Yongcheng International Logistics

Yongcheng International Logistics (浙江勇丞国际物流有限公司, 勇丞国际) is a Zhejiang forwarder. Its tracker is its tenant of the ollogistic.com logistics platform, zjycgj.ollogistic.com,
whose tenant lookup names the firm, and its site, zjycgj.cn, links that tracker.

## How it works

1. `direct`: one JSON post, as the tracking page at `https://zjycgj.ollogistic.com/tracking` sends it, with no cookie,
   token or CAPTCHA: the number, in an array, to the platform's
   `business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync` with the tenant's branch id (4110).
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The request, the not-found answer (`returnStatus` -1, "单号不存在"), the reply's checks and the rows'
clocks are the platform's, in [`ollogistic.ts`](../kuqi/ollogistic.ts), which
[Kuqi Supply Chain](../kuqi/README.md) also uses. No number layout is published, so the adapter
accepts what the lookup takes: 4 to 40 letters, digits, hyphens and underscores, with a digit.

## Notes

- Rows give no zone: each keeps its wall clock in `local_time`. Rows are staged by the shared
  wording rules, then by the waybill's state when none is read.

## Limitations

- The found reply is read as the platform's tracking page reads it: no parcel of this firm has been
  seen found, and its own wordings have not been seen. The live check covers the endpoint and its
  not-found answer.
- No delivery estimate or weight.
- The firm has turned on the platform's track hiding: its tracking page, where its site's form leads, tells every
  visitor that the firm hides its tracks, so the catalog links neither. The lookup still answers, and with no
  number seen found it is not known whether it still returns rows.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page opened the number from its `code` parameter; the catalog still reads such links, but gives none.

## Testing

Set `YONGCHENG_INTERNATIONAL_TRACKING_NUMBER` (and `YONGCHENG_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yongcheng-international`.
