# Equatorial Supply Chain

Equatorial Supply Chain parcels are tracked on its own tracker.

Equatorial Supply Chain (深圳赤道供应链有限公司, 赤道供应链), based in Longhua, Shenzhen, carries freight from China and
Hong Kong to Mexico, the European Union and Russia. Its site is chidaogroup.com. It is not Equator International
(浙江赤道供应链, Yiwu), which has its own tracker.

## Numbers

No public page shows one of its numbers, so there is no rule.

## How it works

The site's 物流查询 page asks the firm's ERP, `erp.api.jiwangyun.com/tms/tracking/getTracking?key=&number=`, with
the tracking key its script carries, without a session or CAPTCHA. The reply holds one entry per number: a code
and message, the onward channel and number, the countries, the parcel's status and the scans with their time,
place, wording and status. A lookup that fails to reach the tracker or hangs gets one more try.

- Code 404 "NoData" for the number asked is the tracker's answer for a number it holds nothing under: not found.
- Code 200 without scans has no history yet. Another code, a refused key, or an entry for another number is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- jiwangyun (集网云) hosts the ERP for several forwarders. The key binds the lookup to this firm: a wrong key is
  refused, and public numbers of other carriers read as not found, so the tracker is not a relay.
- The key is the same for every visitor of the public query page, so it is kept in the adapter.
- The status words are not known, so scans are staged by the shared wording rules.
- A scan time with an offset is kept as that instant. A time without one keeps its wall clock alone: the routes
  cross several countries, and the reply does not say whose clock it is.
- The onward number is kept for the last-mile carrier, and the destination country when it is a country code.
- No public number is known, so the found reply is synthetic, in the layout of the tracker's reply.

## Links

`chidaogroup.com/query?id=` opens the query page and looks the number up.

## Testing

Set `EQUATORIAL_SUPPLY_CHAIN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/equatorial-supply-chain`. The not-found check asks an invented number, or
`EQUATORIAL_SUPPLY_CHAIN_UNKNOWN_NUMBER` when set.
