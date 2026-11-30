# YUEX Logistics

YUEX Logistics parcels use enabled universal providers. There is no dedicated adapter.

YUEX (深圳市悦翔国际货运代理有限公司) is a Shenzhen forwarder selling international express and air
freight through DHL, UPS and airline partners. Its site, yuex-exp.com, serves plain HTTP only, so
the catalog opens its tracker instead.

## Numbers

No public page shows a YUEX number, so there is no rule.

## Why there is no adapter

Its tracker is a tenant of the Kingtrans platform, which answers an open XML lookup without a
session or CAPTCHA. No public number is known to see a found reply.

## Links

The Kingtrans tracking page opens the number from its `bills` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
