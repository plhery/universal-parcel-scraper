# Yunant Logistics

Yunant Logistics parcels use enabled universal providers. There is no dedicated adapter.

Yunant Logistics (云蚁物流) is a Chinese cross-border logistics company.

## Numbers

No public page shows a Yunant number, so there is no rule.

## Why there is no adapter

The tracking page posts the numbers to an open JSON lookup, `/api/track`, without a session or
CAPTCHA. No public number is known to see a found reply.

## Links

The tracking page reads numbers from its `nos` or `no` parameter and searches on load.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
