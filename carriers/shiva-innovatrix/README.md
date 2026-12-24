# SHIVA

SHIVA parcels use enabled universal providers. There is no dedicated adapter.

SHIVA INNOVATRIX handles cross-border e-commerce shipping, customs clearance, warehousing and air
and ocean freight into and out of Korea.

## Numbers

Its Track & Trace page asked for eleven or twelve digits. No public page shows one, so there is no
rule.

## Why there is no adapter

Its host name, www.shivaicl.net, points at a load balancer that no longer exists, and no other site of the company is
known. The catalog marks it as having no official page, so readers get no link and the weekly canary skips it.

## Leads

When it answered, the page's script read `www.shivaicl.net/api/tracking-api/query/<number>` with a key the
page gave every visitor in an `x-api-key` header, and no public number was known to check the replies against.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
