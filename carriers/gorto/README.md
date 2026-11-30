# GORTO Logistics

GORTO Logistics parcels use enabled universal providers. There is no dedicated adapter.

GORTO Logistics (国润通物流) is a Shenzhen forwarder selling Amazon FBA lines by air, sea and express to
the United States and Europe. Its site is china-grt.com.

## Numbers

No public page shows a GORTO number, so there is no rule.

## Why there is no adapter

Its order system's tracking page, on the NextSLS platform, asks
`GET grtexp.nextsls.com/tracking/app?inajax=1&tracking_number=` and gets JSON; a made-up number gets
a generic failure, and no public number is known to see a found reply. The site also links a
Kingtrans tracker, which serves plain HTTP only and another host's certificate over HTTPS.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
