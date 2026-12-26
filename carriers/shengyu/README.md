# Shengyu International Logistics

Shengyu International Logistics (深圳市升誉国际物流有限公司) is a Shenzhen forwarder for cross-border e-commerce sellers,
with air and sea lines and warehousing in China. Its site, shengyugj.com, serves plain HTTP only; its tracking page
on `api.shengyugj.com` answers over HTTPS.

## How it works

1. `direct`: one `GET https://api.shengyugj.com/index/tracknumber/getTrackingByNos?nos={number}`, as the tracking
   page `index/tracknumber/track?nos={number}` sends it on load. It needs no cookie, key, CAPTCHA or
   browser.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker is [CTTYEX's](../cttyex/README.md) system, and the adapter reads it with CTTYEX's
  tracker and parser on this carrier's host: a JSON array with an item per number asked, holding the
  summary's status, the countries and the scans, newest first. The item must echo the whole number in
  capitals. An array encoded once more as a JSON string, as some of the system's trackers send a
  known number's, is decoded first.
- An unknown number is HTTP 200 with the status "查询不到" and no scans. Only that answer is not
  found. A redirect or a 404 is a moved route, a browser check in place of the reply is a challenge,
  and any other reply that is not the expected JSON is a schema failure.

## Notes

- The history after the order's registration is the system's script, not scans. The adapter holds it
  back as planned steps, as [CTTYEX's README](../cttyex/README.md#the-script) explains.
- Rows keep their wall clocks with no instant: no reply with scans has shown which clock its rows
  use. Rows are staged by the system's wording, as CTTYEX's map reads it, else by the shared wording
  rules; a row neither reads has no stage.

## Limitations

- No parcel has been seen found, and the carrier's own wordings have not been seen: the found reply
  is read as the system's layout, which CTTYEX's and its other tenants' trackers show. The live check
  covers the request and the not-found answer.
- No delivery estimate, weight, delivery partner or partner number.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier, its tracking link or a universal provider's carrier name.

## Links

Tracking links open the tracking page with the number as `nos`.

## Testing

Set `SHENGYU_TRACKING_NUMBER` (and `SHENGYU_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/shengyu`.
