# Syrian Post

Syrian Post parcels use enabled universal providers. There is no dedicated adapter.

Syrian Post (المؤسسة السورية للبريد) is the national postal operator of Syria, based in Damascus. Ship24, Track123 and TrackingMore list it as Syrian Post or Syria Post, with its site, www.syrianpost.gov.sy.

## Numbers

Its tracking page's example has the UPU S10 layout ending in SY, Syria's country code.

## Why there is no adapter

Its tracking page posts the number to `/api/public/tracking-v102/lookup`, but the service's status endpoint reports it switched off, so no reply has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
