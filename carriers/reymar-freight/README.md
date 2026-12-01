# Reymar Freight

Reymar Freight is a South African courier and freight company. It tracks waybills through its
[ParcelPerfect tracker](https://reymarfreight.pperfect.com/). Its site, reymarfreight.com, links the
tracker.

## Retrieval

The ParcelPerfect reader of [Bigfoot Express](../bigfoot-express/README.md) reads the tracker with this
courier's public tenant code from `config/config.json`, asking the tenant's `Waybill.getEventData`
service for one waybill. Every visible scan must name that waybill, and clocks have no offset, so they
stay local time. The only not-found answer is the service's own "Event data not found."; any other
error, a page or an incomplete reply is a failure. Scans are staged as the platform's other trackers
word them, kept in [JKJ Express's statuses](../jkj-express/statuses.json).

## Numbers

No public page shows a Reymar Freight waybill. The tracker sends what is typed, upper-cased, without a mask,
so the adapter takes five to twenty letters and digits. There is no detection rule: a waybill is
tracked with Reymar Freight chosen, or from a link to its tracker, `reymarfreight.pperfect.com/?w=<waybill>`.

## Testing

```sh
npm run test:carriers:live -- carriers/reymar-freight
```

`REYMAR_FREIGHT_TRACKING_NUMBER` names a waybill to read; without it, a made-up waybill checks the not-found answer.
