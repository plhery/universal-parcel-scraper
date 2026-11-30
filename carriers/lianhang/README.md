# Lianhang Supply Chain

Lianhang Supply Chain parcels use enabled universal providers. There is no dedicated adapter.

Lianhang Supply Chain (深圳联行供应链) is a Shenzhen forwarder for cross-border e-commerce sellers, with air and sea
lines and warehousing in China. Its site, szlxgyl.com, serves plain HTTP only; its tracking page on `api.szlxgyl.com`
answers over HTTPS.

## Numbers

No public page shows a Lianhang number, so there is no rule.

## Why there is no adapter

Its tracker is the system [CTTYEX's](../cttyex/README.md) adapter reads, on Lianhang's own domain: an open
JSON lookup, `index/tracknumber/getTrackingByNos`, without a session or CAPTCHA. No public number is
known to see a found reply.

## Links

The tracking page opens numbers from its `nos` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
