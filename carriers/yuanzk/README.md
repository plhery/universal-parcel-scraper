# Yuanzk

Yuanzk (源之康, 深圳市源之康有限公司) is a Shenzhen freight forwarder selling international express services.
Only `www.yzk56.com` answers; the bare domain does not. Tracked through the lookup its tracking page
makes.

## How it works

1. `direct`: one `GET https://www.yzk56.com/index/tracknumber/getTrackingByNos?nos={number}`, as the
   tracking page `index/tracknumber/track?nos={number}` sends it on load. It needs no cookie, key,
   CAPTCHA or browser.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker is [CTTYEX's](../cttyex/README.md) system, and the adapter reads it with CTTYEX's
  tracker and parser on Yuanzk's host: a JSON array, served as HTML, with an item per number asked,
  holding the summary's status, the countries and the scans, newest first. The item must echo the
  whole number in capitals. An array encoded once more as a JSON string, as
  [Zecheng's](../zecheng/README.md) tracker sends a known number's, is decoded first.
- An unknown number is HTTP 200 with the status "查询不到" and no scans; the system's English "Not
  Found" reads the same. Only that answer is not found. A redirect or a 404 is a moved route, a
  browser check in place of the reply is a challenge, and any other reply that is not the expected
  JSON is a schema failure.

## Notes

- The history after the order's registration is the system's script, not scans. The adapter holds it
  back as planned steps, as [CTTYEX's README](../cttyex/README.md#the-script) explains.
- Rows keep their wall clocks with no instant. CTTYEX's and LinHan's trackers print Beijing time,
  but no Yuanzk reply with scans has shown which clock its rows use. A consumer dates them by their
  place.
- Rows are staged by the system's wording, as CTTYEX's map reads it, else by the shared wording
  rules; a row neither reads has no stage. The summary's status counts only when no scan has one.
- A row abroad can open with a town, state and ZIP code: they become the location, the ZIP code
  as its last part. The destination's name becomes a country code where it names a country.

## Limitations

- The found reply is read as the system's layout, which CTTYEX's and its other tenants' trackers
  show: no Yuanzk parcel has been seen found, and Yuanzk's own wordings have not been seen. The live
  check covers the request and the not-found answer.
- No delivery estimate, weight, delivery partner or partner number.
- The tracker shows parcels from the last two months.

## Numbers

No public page shows a Yuanzk number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier, its tracking link or a universal provider's carrier name.
The adapter takes the system's numbers, eight to forty letters and digits with one digit at least.
The tests use made-up numbers.

## Links

The tracking page fills its form from its `nos` parameter and looks the number up on load.

## Testing

`YUANZK_TRACKING_NUMBER=… YUANZK_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yuanzk`
