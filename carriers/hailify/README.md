# Hailify

Hailify shipments use enabled universal providers. There is no dedicated adapter.

Hailify delivers online orders the same or the next day with drivers from partner fleets across US cities.

## Numbers

Its numbers are digits. Its tracker has found no public one, so there is no rule.

## Why there is no adapter

The tracking page asks `https://api.hailify.liota.ai/tracking/getorder?scanValue={number}` for the order, with the
shared key its script ships. The gateway refuses a request without the key with HTTP 403 and passes one with it to a
service that answers HTTP 503 to every request, the page's own organization lookup included, so the page finds no
order either. Its script reads the order's `DeliveryStatus` and its `TrackingHistoryLogs` rows (`status`,
`statusDescription`, `localStatusTime`): an adapter can read those once the service answers.

## Links

The page reads the number as the whole query of `tracking.hailify.liota.ai/track?<number>`, which no link rule can
name, so only the template uses it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
