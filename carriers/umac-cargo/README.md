# UMAC Forwarders Express

Select UMAC Forwarders Express and enter the box number. The carrier embeds a public tracker on its website. The adapter calls the guest lookup on that tracker and checks the exact returned box number. [Official tracker](https://www.umaccargo.net/track-your-box-new.html)

The adapter uses recognized actual movements and keeps their calendar dates. The reply gives the delivery town and province and, for a delivered box, who received it; the ending "- Consignee" after that name is left out. Estimates are omitted. The carrier’s current milestone resolves same-day ties when it also appears in the result.

```sh
UMAC_CARGO_TRACKING_NUMBER=… UMAC_CARGO_MISSING_NUMBER=… npm run test:carriers:live -- carriers/umac-cargo
```
