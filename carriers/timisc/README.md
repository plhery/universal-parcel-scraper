# TIMISC

TIMISC parcels use enabled universal providers. There is no dedicated adapter.

TIMISC (广东天美国际供应链有限公司) is a Guangzhou cross-border logistics company with branches in Shenzhen and elsewhere, selling international express, air, sea, rail and truck freight, overseas warehousing and small-parcel lines. 17TRACK and TrackingMore list it as TIMI SC and TIMISC, with its site, www.timisc.com.

## Numbers

TrackShip's page for it gives an example of four letters and ten digits, but its tracker did not find that number, so there is no rule.

## Why there is no adapter

Its tracker page, `http://www.timisc.com/track.htm`, posts `s=<number>` to `/Ajax/SunYou56/Shipping/GetShipmentStateList.aspx` over plain HTTP. A number it does not hold answers `{"Success":false,"Status":0,"Message":null}`; for a found one the page inserts `Message` as HTML the server renders, so the found layout is not in the page's code, and the only public number found is not found there.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
