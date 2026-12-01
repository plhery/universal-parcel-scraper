# Cloud Logistics

Cloud Logistics is a South African courier with a nationwide service. It tracks waybills through its
[ParcelPerfect tracker](https://cloudlogistics.pperfect.com/). Its site, cloudlogistics.co.za, links the
tracker.

## Retrieval

The ParcelPerfect reader of [Bigfoot Express](../bigfoot-express/README.md) reads the tracker with this
courier's public tenant code from `config/config.json`, asking the tenant's `Waybill.getEventData`
service for one waybill. Every visible scan must name that waybill, and clocks have no offset, so they
stay local time. The only not-found answer is the service's own "Event data not found."; any other
error, a page or an incomplete reply is a failure. Scans are staged as the platform's other trackers
word them, kept in [JKJ Express's statuses](../jkj-express/statuses.json).

## Numbers

No public page shows a Cloud Logistics waybill. The tracker sends what is typed, upper-cased, without a mask,
so the adapter takes five to twenty letters and digits. There is no detection rule: a waybill is
tracked with Cloud Logistics chosen, or from a link to its tracker, `cloudlogistics.pperfect.com/?w=<waybill>`.

## Testing

```sh
npm run test:carriers:live -- carriers/cloud-logistics-za
```

`CLOUD_LOGISTICS_ZA_TRACKING_NUMBER` names a waybill to read; without it, a made-up waybill checks the not-found answer.
