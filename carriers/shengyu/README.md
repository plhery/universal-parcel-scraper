# Shengyu International Logistics

Shengyu International Logistics parcels use enabled universal providers. There is no dedicated adapter.

Shengyu International Logistics (深圳市升誉国际物流有限公司) is a Shenzhen forwarder for cross-border e-commerce sellers,
with air and sea lines and warehousing in China. Its site, shengyugj.com, serves plain HTTP only; its tracking page
on `api.shengyugj.com` answers over HTTPS.

## Numbers

No public page shows a Shengyu number, so there is no rule.

## Why there is no adapter

Its tracker is the system [CTTYEX's](../cttyex/README.md) adapter reads, on Shengyu's own domain: an open
JSON lookup, `index/tracknumber/getTrackingByNos`, without a session or CAPTCHA. No public number is
known to see a found reply.

## Links

The tracking page opens numbers from its `nos` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
