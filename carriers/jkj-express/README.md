# JKJ Express

JKJ Express parcels use enabled universal providers. There is no dedicated adapter.

JKJ Express is a Johannesburg courier with road freight, airfreight and distribution across South
Africa. Its site is jkjexpress.co.za.

## Numbers

No public page shows a JKJ Express waybill, so there is no rule.

## Why there is no adapter

Its tracker is a tenant of ParcelPerfect, whose waybill service answers without a session or
CAPTCHA, the same client as [Primetime Express](../primetime-express/README.md) and the other
tenants. A made-up waybill gets the service's "Event data not found.", and no public waybill is
known to see a found reply.

## Links

`jkjexpress.pperfect.com/?w=<waybill>` opens one waybill: the page stores the number and moves to
its waybill view.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
