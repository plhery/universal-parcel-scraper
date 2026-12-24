# Longmao International

Longmao International (龙猫国际, 深圳市龙猫国际物流有限公司) is a Shenzhen forwarder. Its site, longmaoguoji.com, links this tracker.

## How it works

Its tracker at `159.75.54.38:8888` is a tenant of the Kingtrans (金创) forwarder platform, which answers over plain HTTP only, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. On the line to New
  Zealand, NZ Post's records of the number's allocation and of delivery instructions come without a
  place on NZ Post's clock and are read on New Zealand's: read on China's, the allocation came
  five hours before the UBI facility scan it follows by seconds.
- The stage comes from the wording in [status.ts](status.ts), from [statuses.json](statuses.json);
  a row the map lacks is read by the shared wording rules. Delivery instructions added move
  nothing and keep the stage of the scan before them.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the
  carrier instead of probing it.

## Limitations

- A found record holds the Shenzhen transit centre's Chinese rows, then the English rows of the line
  abroad, such as UBI Smart Parcel's and NZ Post's to New Zealand. A row neither the map nor the
  shared rules read has no stage.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

Its numbers have `LONGM`, ten digits and `YQ`: the ending and ten digits are those of the Chinese
platform its peers' numbers share, and the five-letter prefix names the forwarder, as JS Express's
`JSE` and FAR International's `FAR` do. Rule `longmao-international-1` claims that layout. No
public page shows one; the sample is made up in the shape of a parcel the app tracked. ParcelsApp
names the carrier Longmao International Logistics.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `LONGMAO_INTERNATIONAL_TRACKING_NUMBER` (and `LONGMAO_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/longmao-international`.
