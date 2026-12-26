# Chuanshanjia Logistics

Chuanshanjia Logistics (川山甲物流, 深圳市川山甲物流有限公司) is a Shenzhen logistics company. Its site, szcsjwl.cn,
serves plain HTTP only; its tracker is on `api.szcsjwl.cn`, over HTTPS. Tracked through the lookup
its tracking page makes.

## How it works

1. `direct`: one `GET https://api.szcsjwl.cn/index/tracknumber/getTrackingByNos?nos={number}`, as
   the tracking page `index/tracknumber/track?nos={number}` sends it on load. It needs no cookie,
   key, CAPTCHA or browser.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker is [CTTYEX's](../cttyex/README.md) system, and the adapter reads it with CTTYEX's
  tracker and parser on Chuanshanjia's host: a JSON array, served as HTML, with an item per number
  asked, holding the summary's status, the countries and the scans, newest first. The item must echo
  the whole number in capitals. An array encoded once more as a JSON string, as
  [Zecheng's](../zecheng/README.md) tracker sends a known number's, is decoded first.
- An unknown number is HTTP 200 with the status "查询不到" and no scans; the system's English "Not
  Found" reads the same. Only that answer is not found. A redirect or a 404 is a moved route, a
  browser check in place of the reply is a challenge, and any other reply that is not the expected
  JSON is a schema failure.

## Notes

- The history after the order's registration is the system's script, not scans. The adapter holds it
  back as planned steps, as [CTTYEX's README](../cttyex/README.md#the-script) explains.
- Every row is on Beijing time, abroad too, as on CTTYEX's and LinHan's trackers, so each is an
  instant there: read on Georgia's clock, an acceptance at Norcross would come nine hours after the
  tracker first listed it, and 17TRACK gives the rows in Los Angeles at the instants Beijing's clock
  makes of them.
- Rows are staged by the system's wording, as CTTYEX's map reads it, else by the shared wording
  rules; a row neither reads has no stage. The summary's status counts only when no scan has one.
- A row abroad can open with a town, state and ZIP code: they become the location, the ZIP code
  as its last part. The destination's name becomes a country code where it names a country.

## Limitations

- The found reply is read as the system's layout, which CTTYEX's and its other tenants' trackers
  show. A parcel the app tracked came back in that layout, and CTTYEX's map read each of its scans.
  The live check covers the request and the not-found answer.
- No delivery estimate, weight, delivery partner or partner number.
- The tracker shows parcels from the last two months.

## Numbers

Chuanshanjia's numbers are `CSJ`, ten digits and `YQ`, and 17TRACK names the carrier CSJWL. Few are
known, so the rule offering Chuanshanjia for that layout is low and recognition asks its tracker.
Other parcels reach it by an explicit carrier, its tracking link or a universal provider's carrier
name. The adapter takes the system's numbers, eight to forty letters and digits with one digit at
least. The samples are in [`numbers.json`](numbers.json), and the tests use made-up numbers.

## Links

The tracking page fills its form from its `nos` parameter and looks the number up on load.

## Testing

`CHUANSHANJIA_TRACKING_NUMBER=… CHUANSHANJIA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/chuanshanjia`
