# Huanyi International

Huanyi International (深圳市环易国际物流有限公司, 环易国际) is a Shenzhen forwarder that ships e-commerce parcels from
China to Europe and North America. Its site is huanyi56.com, whose "track" menu opens its order system's track
query at `http://39.108.229.155/#/baseData/TrackQuery`.

## How it works

1. `direct`: `POST http://39.108.229.155/api/re-toms/v1`, over plain HTTP as the page sends it, with the JSON the track
   query page's script sends for a guest: the method `getTrackInfoOutside`, the number as a string in
   `param.codes`, `noUserCode: "1"`, a timestamp, the token the script signs it with and `lang: "en_US"`. The token
   is part of the MD5 of the method, the timestamp, "undefined" for the customer code a guest lacks, and a key the
   script gives every visitor; this build leaves the login key out. It needs no cookie, CAPTCHA or browser.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply lists one entry per number asked under `data.detail[""]`, which must name the whole number asked. A
  number the tracker knows is `ask: 1` with the shipment, its own number or the line's matching the number asked,
  and its scans, each a wall clock, a place, a wording and a code.
- A number the tracker has nothing for is `ask: 0` with "Trajectory Information does not exist"
  (轨迹信息不存在). Only that answer is not found. Another `ask: 0` or a reply code other than 200 is
  inconclusive, a redirect or a 404 is a moved route, HTTP 403 or a browser check is a challenge, and a reply that
  is not the expected JSON is a schema failure.

## Notes

- The codes are sent as a string, as the page sends them: the tracker answers a list of codes with shipments the
  number does not name.
- Scans are staged by the platform's status list, which each reply carries in `data.status`: AF already online,
  CC delivered, CF failed to deliver, UE returned. ND holds the line's scans in the line's words and is read by
  its wording, as is any other code.
- Scan times carry no zone and are kept as wall clocks in `local_time`. A place written `office|town` reads
  "office, town".
- The line's number becomes `delivery_tracking_number` only when one carrier's high-confidence rule claims it.
  The recipient's name and town and the customer's reference are not read.
- No public number is known, so the shipment reply is checked against a synthetic reply in the reader's shape;
  the numbers' layout is unknown and no rule offers this carrier.
- [Tocinda](../tocinda/README.md), [Kuayuan Express](../kuayuan-express/README.md) and
  [WLD Express](../wld-express/README.md) run the same order system, read through
  [retoms.ts](../kuayuan-express/retoms.ts).

## Testing

Set `HUANYI_INTERNATIONAL_TRACKING_NUMBER` (and `HUANYI_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/huanyi-international`.
