# Yuanzk

Yuanzk parcels use enabled universal providers. There is no dedicated adapter.

Yuanzk (源之康, 深圳市源之康有限公司) is a Shenzhen freight forwarder selling international express
services. Only `www.yzk56.com` answers; the bare domain does not.

## Numbers

No public page shows a Yuanzk number, so there is no rule.

## Why there is no adapter

Its tracker is the system [CTTYEX's](../cttyex/README.md) adapter reads, on Yuanzk's own domain: an open
JSON lookup, `index/tracknumber/getTrackingByNos`, without a session or CAPTCHA. No public number is
known to see a found reply.

## Links

The tracking page opens numbers from its `nos` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
