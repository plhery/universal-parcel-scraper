# Onefly Logistics

Onefly Logistics parcels use enabled universal providers. There is no dedicated adapter.

Onefly Logistics (久鼎国际物流, 深圳市久鼎国际物流有限公司) is a Shenzhen forwarder of dedicated lines to Africa. Its site is onefly56.com.

## Why there is no adapter

Its tracking page posts the number as `shipperCode` to `api/OrderInterface/QueryTrack` on jiuding.ox1000.com, over plain HTTP, without a session or CAPTCHA, and answers an unknown number with an empty `Data` list. No public page shows an Onefly number, so a found reply has not been seen.

## Links

Its tracking page takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
