# Huanya Baishi Cross-border Logistics

Huanya Baishi Cross-border Logistics (东莞寰亚百世跨境电商物流有限公司) is a Dongguan forwarder. Its tracker is its
tenant of the ollogistic.com logistics platform, 593651.ollogistic.com, whose tenant lookup names
the firm and which its site, bskj56.cn, links. It is not BEST Inc. or its cross-border arm, though
the platform's lookup shortens its name to 百世跨境.

## How it works

1. `direct`: one JSON post, as the tracking page at `https://593651.ollogistic.com/tracking` sends it, with no cookie,
   token or CAPTCHA: the number, in an array, to the platform's
   `business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync` with the tenant's branch id (3595).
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
- No delivery estimate or weight, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page opens the number from its `code` parameter.

## Testing

Set `HUANYA_BAISHI_TRACKING_NUMBER` (and `HUANYA_BAISHI_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/huanya-baishi`.
