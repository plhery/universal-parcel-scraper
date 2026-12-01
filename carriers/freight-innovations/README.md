# Freight Innovations

Freight Innovations is a South African courier and freight company carrying road and air freight,
imports and exports. It tracks waybills through its [ParcelPerfect
tracker](https://freight-innovations.pperfect.com/). The tracker's public configuration names its site,
freight-innovations.co.za.

## Retrieval

The ParcelPerfect reader of [Bigfoot Express](../bigfoot-express/README.md) reads the tracker with this
courier's public tenant code from `config/config.json`, asking the tenant's `Waybill.getEventData`
service for one waybill. Every visible scan must name that waybill, and clocks have no offset, so they
stay local time. The only not-found answer is the service's own "Event data not found."; any other
error, a page or an incomplete reply is a failure. Scans are staged as the platform's other trackers
word them, kept in [JKJ Express's statuses](../jkj-express/statuses.json).

## Numbers

No public page shows a Freight Innovations waybill. The tracker sends what is typed, upper-cased, without a mask,
so the adapter takes five to twenty letters and digits. There is no detection rule: a waybill is
tracked with Freight Innovations chosen, or from a link to its tracker, `freight-innovations.pperfect.com/?w=<waybill>`.

## Testing

```sh
npm run test:carriers:live -- carriers/freight-innovations
```

`FREIGHT_INNOVATIONS_TRACKING_NUMBER` names a waybill to read; without it, a made-up waybill checks the not-found answer.
