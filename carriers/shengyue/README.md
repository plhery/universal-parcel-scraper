# Shengyue International

Tracks shipments of Shengyue International (SYGJWL, 盛越国际, 深圳市盛越国际物流有限公司), a Shenzhen forwarder
whose lines to Europe and the United States hand parcels to the national post. Its site is shengyue56.com.

## How it works

The tracking page on shengyue56.com reads one record of the forwarder's Hualei (华磊) tenant through its own JSON API.
The adapter asks that API and reads the record with the platform's shared reader ([hualei.ts](../gzyl/hualei.ts)):

1. `direct`: one GET to `https://shengyue56.com/api/tracking?no=<number>`.
2. `retry`: the same read once more after a request fails to reach the service or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The reply echoes the number asked rather than the record's own numbers, so the echo is what binds it to the
  lookup. The page's examples are the delivery carrier's numbers: the tracker finds a record by them.
- The reply holds the platform's rows, the line's, and the delivery carrier's copies in one list, newest first.
  None states a zone, and the delivery carrier's rows come on its own clock, so every row keeps its wall clock.
  USPS's rows at midnight carry only their day.
- The status map holds the platform's rows the shared wording rules do not read: the order's data, the warehouse
  departure, the export's release and the flight. The reply's own status word is not read: the rows decide.
- An answer with no row and the "暂无轨迹信息" message is not-found. A record with a destination, product or status
  but no row is held without scans.
- The record's product name is the service name.

## Limitations

- The reply names no delivery carrier, so none is given, though the rows copy its scans through delivery.
- No delivery estimate or weight.

## Numbers

Detection never offers the carrier: its numbers are the delivery carrier's, which that carrier's own rules claim.
Parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links carry the number as `no` on `shengyue56.com/pages/tracking.html`.

## Testing

Set `SHENGYUE_TRACKING_NUMBER` (and `SHENGYUE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/shengyue`.
