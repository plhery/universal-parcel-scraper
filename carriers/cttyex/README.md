# CTTYEX

CTTYEX (深圳诚泰通运国际物流, Shenzhen Chengtai Tongyun) is a Shenzhen forwarder of
cross-border e-commerce parcels from China. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `GET https://www.cttyvip888.com/index/tracknumber/getTrackingByNos?nos={number}`,
   as the tracking page's script sends it on load. It needs no cookie, token, key or browser.
   The reply is a JSON array, served as HTML, with an item per number asked: the summary's status
   in Chinese, the origin and destination countries in Chinese, and the scans in English, newest
   first.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker matches the whole number in capitals, so the adapter sends it in capitals, and the
  item must echo it.
- The adapter asks in Chinese, the page's language, with `Accept-Language: zh-CN`. The tracker
  fails with HTTP 500 for the `*` Node's fetch sends by default, and words the summary and the
  countries in English only for exactly `en`.
- An unknown number is HTTP 200 with the status "查询不到" ("Not Found" in English) and no scans.
  Only that answer is not found. A lookup without a number gets `{"success":false}`, which is
  inconclusive.
- A redirect or a 404 is a moved route. A browser check in place of the reply is a challenge, and
  any other reply that is not the expected JSON is a schema failure.
- Recognition makes the same request.
- [Jifan's](../jifan/README.md) tracker is the same system, and its adapter shares this parser.
- [Hanbang's](../hanbang/README.md), [Yuanzk's](../yuanzk/README.md) and [Chuanshanjia's](../chuanshanjia/README.md)
  trackers are the same system on their own hosts; their adapters run `TrackingByNosTracker` with their
  lookup. Hanbang's and Yuanzk's keep rows on wall clocks, since no reply of theirs with scans has been seen.

## The script

The system writes a parcel's history from one script and shows each step when its time comes. Every
parcel gets the same steps in the same order whatever its country, from the receiving point in China
to the sorting centers and the delivery. The flight never leaves at the time of another parcel's, the
steps abroad fall evenly over day and night, and the delivery falls in China's daytime, which is the
night of the parcel's town. No delivering carrier is named and no number of one is given. A
[review of LinHan's parcel](https://www.trustpilot.com/reviews/6a60dd0e8ea43d59d021437c) says it never came although
the tracking showed it as delivered.

So the adapter keeps the order's registration as the parcel's only event and answers with the later
steps as `planned_events`, their clocks in `written_ahead`, however long ago those passed
([`script.ts`](script.ts)). A row in words the script does not use stays a scan. The copies universal
providers relay lose the same rows (`withoutScriptCopies` in
[`providers/shared/scripts.ts`](../../providers/shared/scripts.ts)). It holds for every carrier on the
system.

## Notes

- The steps are CTTYEX's own in China, from the order data to the departure from the
  origin airport, then the destination agent's and the last-mile network's, worded as on
  [LinHan's](../linhan/README.md) tracker, the same system: the arrival, the import clearance, the
  processing and sorting centers. Rows print a wall clock to the second without a zone, on
  Beijing time for every row as on LinHan's tracker, so each is an instant there, abroad too.
- A row abroad can open with the port's town or the recipient's town, state and ZIP code. The town
  and state become the location, with the ZIP code after them, as on LinHan's tracker; a processing
  center's town stays in its wording. [`identity.ts`](identity.ts) lets a row take over the one an
  app stored from its wall clock with its place in the wording.
- The tracker has no codes. [`status.ts`](status.ts) stages the rows by their wording, and a step
  after the flight it does not list by LinHan's map; others go through the shared wording rules.
  The destination network's "Internationaliy Package received at processing center" is in transit,
  not an acceptance. The last-mile network's "Accepted at … Regional Destination
  Facility" is in transit: CTTYEX took the parcel in China. The newest staged scan decides the parcel's stage. The
  summary's status repeats the script's last step, and counts only when no row has a stage.
- The destination's Chinese name becomes a country code where it names a country, and is kept as
  written otherwise.

## Limitations

- No location for CTTYEX's steps in China, and no delivery estimate, weight, delivery partner or
  partner number.
- The tracker keeps parcels for two months.

## Numbers

Its tracking numbers are CTTY, ten digits and CN, CTTY standing for Chengtai Tongyun. The shape
is fixed and no other carrier's rule takes it, so the rule has high confidence. No public
number has been found, so the corpus holds a synthetic one.

## Links

`www.cttyvip888.com/index/tracknumber/track?nos={number}` opens one parcel on the carrier's
tracker, which looks the number up on load.

## Testing

`npm run test:carriers:live -- carriers/cttyex`, with `CTTYEX_TRACKING_NUMBER` and optionally
`CTTYEX_UNKNOWN_NUMBER` set outside the repository.
