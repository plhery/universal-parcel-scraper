# Chuanshanjia Logistics

Chuanshanjia Logistics parcels use enabled universal providers. There is no dedicated adapter.

Chuanshanjia Logistics (川山甲物流, 深圳市川山甲物流有限公司) is a Shenzhen logistics company. Its site,
szcsjwl.cn, serves plain HTTP only, so the catalog opens its tracker on `api.szcsjwl.cn` instead.

## Numbers

No public page shows a Chuanshanjia number, so there is no rule.

## Why there is no adapter

Its tracker is the system [CTTYEX's](../cttyex/README.md) adapter reads, on Chuanshanjia's own domain: an open
JSON lookup, `index/tracknumber/getTrackingByNos`, without a session or CAPTCHA. No public number is
known to see a found reply.

## Links

The tracking page opens numbers from its `nos` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
