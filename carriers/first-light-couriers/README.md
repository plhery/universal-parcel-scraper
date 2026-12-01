# First Light Couriers

First Light Couriers is a South African courier sending parcels by road, air and sea, at home and
abroad. It tracks waybills through its [ParcelPerfect
tracker](https://firstlightcouriers.pperfect.com/). Its site, firstlightcouriers.com, links the tracker.

## Retrieval

The ParcelPerfect reader of [Bigfoot Express](../bigfoot-express/README.md) reads the tracker with this
courier's public tenant code from `config/config.json`, asking the tenant's `Waybill.getEventData`
service for one waybill. Every visible scan must name that waybill, and clocks have no offset, so they
stay local time. The only not-found answer is the service's own "Event data not found."; any other
error, a page or an incomplete reply is a failure. Scans are staged as the platform's other trackers
word them, kept in [JKJ Express's statuses](../jkj-express/statuses.json).

## Numbers

No public page shows a First Light Couriers waybill. The tracker sends what is typed, upper-cased, without a mask,
so the adapter takes five to twenty letters and digits. There is no detection rule: a waybill is
tracked with First Light Couriers chosen, or from a link to its tracker, `firstlightcouriers.pperfect.com/?w=<waybill>`.

## Testing

```sh
npm run test:carriers:live -- carriers/first-light-couriers
```

`FIRST_LIGHT_COURIERS_TRACKING_NUMBER` names a waybill to read; without it, a made-up waybill checks the not-found answer.
