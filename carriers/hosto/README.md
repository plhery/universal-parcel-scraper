# HOSTO Logistics

HOSTO Logistics parcels use enabled universal providers. There is no dedicated adapter.

HOSTO Logistics (豪速通) is a Shenzhen forwarder selling FBA freight, commercial express and air
freight. Its site, hostoexp.com, does not answer HTTPS, so the catalog opens its tracker instead.

## Numbers

No public page shows a HOSTO number, so there is no rule.

## Why there is no adapter

Its order system's tracking page, on the NextSLS platform, asks
`GET hasuto.nextsls.com/tracking/app?inajax=1&tracking_number=` and gets JSON; a made-up number gets
a generic failure, and no public number is known to see a found reply.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
