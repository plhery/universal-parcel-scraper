# Japan Post

Japan Post items, tracked through the anonymous [English tracking portal](https://trackings.post.japanpost.jp/services/srv/search?locale=en).
Accepts checksum-valid S10 references and 11–13 digit domestic numbers.
Detection offers a 12-digit domestic number or an 11-digit registered mail number among other
carriers only when the digits before the last, divided by seven, leave the last digit.
Recognition asks Japan Post about both with the same lookup, first when the number is looked up
from Japan. Detection leaves `U`-prefixed numbers ending `JP` out.

## How it works

1. `direct`: one GET to `https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1={number}&locale=en`.
   No cookies, browser or key. 15 s default deadline (or the router's budget), 1 MB cap, caller
   cancellation.

## Notes

- `U`-prefixed customs labels are rejected:
  [Japan Post says they are not tracking barcodes](https://www.post.japanpost.jp/service/send/oversea/information/ems_search_en.html).
- Identity comes from the `Item number` cell of the details table (`配達状況詳細`), not the echoed
  form field. Exactly one details table and one history table (`履歴情報`) must exist. Changed headers
  or malformed rows fail the parse instead of silently dropping a newer scan. The details table pairs
  heading rows with value rows: one pair for international items, two for domestic ones.
- A domestic item's designated delivery day becomes `expected_delivery`, with its time slot when the
  sender chose one (`2026-09-03 14:00–16:00`). It is the sender's plan, not a scan: a scan dated after
  that day, delivery, return or an exception clears it. The class of goods (Yu-Pack, EMS, Parcel)
  becomes `service_name`. Size class, the expected delivery office and the piece count are
  discarded.
- Not-found is the result table (`照会結果`) holding the number and `** Your item was not found…`.
  HTTP 404/410 means the endpoint is gone (transport error), not the parcel.
- During system maintenance the portal answers every number with HTTP 200 and a page titled
  `メンテナンス中`; it reads as maintenance, never as an absent item.
- History rows come in pairs: the event row, then the office's postal code, which ends the scan's
  place. What the free-form details column adds follows the label in brackets, unless it is a heading
  without its value ("Retention period:"); the stage is the label's. Office contacts are discarded.
- The history header labels overseas scans as local time: a scan abroad carries the clock of the
  post that made it, as Singapore Post's, Ukrposhta's and Canada Post's offsets for the same scans
  show. Every event keeps its wall clock in `local_time`. A UTC `time` is added only when the row's
  own Prefecture/Country cell names a Japanese prefecture (`Asia/Tokyo`) or a country
  `countryTimeZone` gives one zone (the portal's `KOREA REP`, `HONG KONG` and `REPUBLIC OF SERBIA`
  are mapped first), and the timestamp is full and unambiguous (not date-only, not in a DST gap or
  fold). Other countries, such as `UNITED STATES OF AMERICA`, `CANADA`, `KAZAKHSTAN` or `GEORGIA`,
  stay local. So do Spain, Portugal and France, whose posts also deliver on other clocks under the
  same name: the Canaries, Madeira, the Azores and the overseas departments Japan Post's France
  covers. A delivery scan names no office, only the country. The one exception is a Spanish row
  at Correos' Madrid office of exchange, `MADRID AP` in the UPU code list: that office is on the
  mainland, so the row is dated on `Europe/Madrid`. A delivered item's final scan with such a time also sets `delivered_at`.
  Another scan's zone, any other office or the destination never fills the gap: a guessed zone
  produces wrong instants that look authoritative.
- An international item's table never states its destination. The country a row of the destination's own post
  names (its office of exchange, import customs, delivery office or delivery) becomes `destination_country`,
  so that post is asked about the item too. A row in the issuer's own country is the item coming back.
- `last_update` is set only when the latest row itself resolved; otherwise it is null and
  `last_update_local` carries the wall clock. Routing then also tries universal providers for a dated
  timeline, keeps the direct history as fallback, and never lets an unresolved result overwrite a
  richer saved summary.
- Rows arrive oldest first and are reversed, not sorted, so mixed resolved and unresolved rows keep
  the carrier's order. Exact duplicates are dropped; the latest 100 are kept.
- "Item returned from import Customs" is still in transit. A domestic `Retention` row (held at the
  delivery office after a missed delivery, for counter collection or until a designated day) stays in
  transit because the label does not say which, and so does the destination post's "Item held at
  delivery depot/delivery office". Unknown wording stays unknown.
- A delivery stays the item's status when later rows are not a return or another problem: a
  destination post can log its customs system returning the item an hour after its "Final delivery".
  `last_update` still follows the newest row.
- "Returned to Sender", and "Returned to sender" at an office abroad, say that office sent the item back: an
  exception, the return under way, not the item with its sender. Japan Post
  [says](https://www.post.japanpost.jp/service/send/oversea/information/ems_search_en.html) such a row can also
  stand for a delivery there after a return entered by mistake, which the row alone does not tell.
- An item its own post has back is on its way to the sender: from "Return to sender", or its arrival at an
  inward office of exchange in the country that issued its number, the later rows read as that way back and
  the "Final delivery" there as returned. An item customs abroad stopped is on it once it leaves that
  country. A new dispatch abroad from the issuing country, or a delivery or an inward office in another
  country, ends that way back: the item had only gone astray.
- Prior art: [BINM7MD/jp-post-api](https://github.com/BINM7MD/jp-post-api) (MIT) uses the same
  endpoint and row pairing.

## Limitations

- No estimate for international items.
- Japan Post [says](https://www.post.japanpost.jp/service/send/oversea/information/ems_search_en.html) its
  "Final delivery" of an EMS in France, the United Kingdom or Germany can be an item kept at the post office after
  a missed delivery, or held by customs. Only the destination post's own scans tell.
- Rows in countries with several clocks, and rows in Spain, Portugal and France other than
  Madrid's office of exchange, keep wall clocks, so such an item's last update can have no
  instant.
- The portal keeps an item's history for 100 days after handling; older numbers read as not found.

## Testing

`npm run test:carriers:live -- carriers/japan-post` with `JAPAN_POST_TRACKING_NUMBER`.
