# Faster Shipe

Faster Shipe (Fastershipe) is a domestic express courier in Riyadh with its own drivers, delivering
to Saudi cities. It is not Faster Express & Cargo, [faster-ae](../faster-ae/README.md) in the
catalog. Its site is fastershipe.com.

## Numbers

Its numbers are FS and nine digits, as its tracking page's script describes. Only one public example
is known, so there is no rule.

## Retrieval

The tracking page requests `/api/track.php?id=<number>`. The API identifies the shipment and marks its current milestone. Earlier and future milestones have no scan clocks, so the adapter returns a status summary, with the recipient's name and town and, once the parcel is on its way to them, the driver's name. The weight has no unit and the estimate, such as 24 hours, no start, so neither is read. A missing shipment has a specific Arabic error on HTTP 404.

## Links

`fastershipe.com/track.php?id=<number>` opens one shipment. Older `track.html` links redirect there
and are read too.

## Testing

`FASTER_SHIPE_TRACKING_NUMBER=… FASTER_SHIPE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/faster-shipe`
