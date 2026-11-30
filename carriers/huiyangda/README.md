# Huiyangda International Logistics

Huiyangda International Logistics parcels use enabled universal providers. There is no dedicated adapter.

Huiyangda (汇洋达国际物流, HYD) is a Shenzhen forwarder for cross-border e-commerce sellers on Amazon, Shopify and
other marketplaces, with dedicated lines to North America, Europe and Australia. Its site, szhydo.cn, links its
tracking page on `api.szhydo.cn`, which answers over HTTPS.

## Numbers

No public page shows a Huiyangda number, so there is no rule.

## Why there is no adapter

Its tracker is the system [CTTYEX's](../cttyex/README.md) adapter reads, on Huiyangda's own domain: an open
JSON lookup, `index/tracknumber/getTrackingByNos`, without a session or CAPTCHA. No public number is
known to see a found reply.

## Links

The tracking page opens numbers from its `nos` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
