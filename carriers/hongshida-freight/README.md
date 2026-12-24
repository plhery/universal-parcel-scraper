# Hongshida International Freight

Hongshida International Freight (广州宏视达国际货运代理有限公司) is a Guangzhou forwarder. Its tracker is its
tenant of the jiyunamei.com forwarder platform, gzhsd56.jiyunamei.com, which its tracking site,
hsd-track.com, links. Its own site, www.gzhsd56.com, names the firm and the same tenant code on the
platform's former a-56.com host.

## How it works

1. `direct`: one form post, as the tracking page at `http://gzhsd56.jiyunamei.com:5903/track/ViewTrack` sends it, with no cookie, token or
   CAPTCHA: the number, with the tenant's code (`gzhsd56`) as a guest, to the platform's `/ashx/a3.ashx`.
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

Set `HONGSHIDA_FREIGHT_TRACKING_NUMBER` (and `HONGSHIDA_FREIGHT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/hongshida-freight`.
