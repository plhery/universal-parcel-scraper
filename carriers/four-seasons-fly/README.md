# Four Seasons Fly

Four Seasons Fly (深圳四季正扬网络科技有限公司, 四季正扬) is a Shenzhen consolidator that sold China Post ePacket,
Azerbaijan Post and Kyrgyz Post lines. Its site, fourseasonsfly.net, now carries the name 中安电子
(深圳中安电子网络科技有限公司) and keeps the same order system and tracking page at
`http://www.fourseasonsfly.net/tracking`.

## How it works

1. `direct`: `GET http://www.fourseasonsfly.net/tracking` for the session cookie the lookup needs (without one it
   redirects to the site's error page), then `POST http://www.fourseasonsfly.net/tracking/query0506.json`, over plain
   HTTP as the page sends it (the site serves no HTTPS), with the form the page posts: `transportNo`, the number
   alone, and an empty `drawRand`.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.
3. `captcha`: the page shows a jigsaw slider when the reply is code `-1`, which the server sends to a session that repeats
   lookups within a minute. The jigsaw is checked against the position the server sends in that reply's
   `msg` (`x_y`, or `null_null` before it drew one), so the lookup sends it back as `drawRand` in the same session,
   as the page does once the slider is dropped. A wrong answer gets a new position; after two answers the lookup
   stops with a challenge.

- The reply's `content` holds one entry for the number asked: the parcel's own number, its line's number, a status
  code, the destination country and the scans, each a wall clock and a wording, newest first. The entry must name
  the number asked as the parcel's own number, its line's or the shipper's order number.
- A number the tracker holds nothing for is an entry of status `ERROR_TRACKING` without numbers ("查询不到"). Only
  that answer is not found. Another code is the page's "查询追踪信息失败" and inconclusive, a redirect or an
  error status is a tracker out of service, HTTP 403 or a verification page is a challenge, and a reply that is not
  the expected JSON is a schema failure.

## Notes

- The status codes are the parcel's, as the page names them: `STORED` collected, `TRANSPORTING` in transit and
  `DELIVERED` delivered. A delivery the code states stands; otherwise the newest scan the shared wording rules
  stage leads, as it says more than "collected" or "in transit". Scans carry only their wording.
- Scan times carry no zone and are kept as wall clocks in `local_time`.
- The line's number becomes `delivery_tracking_number`, as the page shows it beside the parcel's; its carrier is
  named only when one carrier's high-confidence rule claims it. The shipper's order number is not kept.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape the page's
  script reads; the numbers' layout is unknown and no rule offers this carrier.

## Testing

Set `FOUR_SEASONS_FLY_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/four-seasons-fly`. The not-found check asks for a public China Post sample
unless `FOUR_SEASONS_FLY_UNKNOWN_NUMBER` names another number.
