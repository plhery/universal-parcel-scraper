# Jiachi Yuntong International Logistics

Jiachi Yuntong International Logistics (深圳市嘉驰运通国际物流有限公司) is a Shenzhen forwarder. Its tracker is its
tenant of the jiyunamei.com forwarder platform, szjcgj.jiyunamei.com, which its site,
www.jcgjhy.com, links. It is not [Jiachi Logistics](../jiachi56/README.md), a Shenzhen road freight
firm on another platform.

## How it works

1. `direct`: one form post, as the tracking page at `http://szjcgj.jiyunamei.com:5903/track/ViewTrack` sends it, with no cookie, token or
   CAPTCHA: the number, with the tenant's code (`szjcgj`) as a guest, to the platform's `/ashx/a3.ashx`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The tracker is served over plain HTTP only. The request, the not-found answer (the number echoed with an
empty id, "无此单号"), the reply's checks and the rows' clocks are the platform's, in [`jiyunamei.ts`](../feihu-logistics/jiyunamei.ts), which [Feihu Logistics](../feihu-logistics/README.md) also uses.
No number layout is published, so the adapter accepts what the lookup takes: 4 to 40 letters, digits,
hyphens and underscores, with a digit.

## Notes

- Rows give no zone: each keeps its wall clock in `local_time`, unless it states an offset. Rows are
  staged by the shared wording rules.
- The parcel's four numbers (customer, waybill, transfer, second leg) all find it; the waybill number
  is the canonical one. When the tenant names the express that took the parcel over (DHL, FedEx, UPS or
  TNT) and the transfer number is that express's own, both are kept as the delivery carrier.

## Limitations

- The found reply is read as the platform's tracking page reads it: no parcel of this firm has been
  seen found, and its own wordings have not been seen. The live check covers the endpoint and its
  not-found answer.
- No delivery estimate or weight. The destination's city and the piece count are not read.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page opens the number from its `NOS` parameter.

## Testing

Set `JIACHI_YUNTONG_TRACKING_NUMBER` (and `JIACHI_YUNTONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/jiachi-yuntong`.
