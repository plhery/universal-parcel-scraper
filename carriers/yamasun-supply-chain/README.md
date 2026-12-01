# Yamasun International Supply Chain

Yamasun International Supply Chain (广州亚马孙国际供应链管理有限公司) is a Guangzhou forwarder. Its tracker is its
tenant of the ollogistic.com logistics platform, amasonscm.ollogistic.com, whose tenant lookup names
the firm and which its site, amasonscm.cn, links. It is not Amazon or any of its logistics services.

## How it works

1. `direct`: one JSON post, as the tracking page at `https://amasonscm.ollogistic.com/tracking` sends it, with no cookie,
   token or CAPTCHA: the number, in an array, to the platform's
   `business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync` with the tenant's branch id (661).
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

Set `YAMASUN_SUPPLY_CHAIN_TRACKING_NUMBER` (and `YAMASUN_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yamasun-supply-chain`.
