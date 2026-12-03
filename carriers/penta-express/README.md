# Penta Express

Penta Express parcels use enabled universal providers. There is no dedicated adapter.

Penta Express, based in Karachi since 1997, carries documents and parcels within Pakistan and
abroad, with a customer portal and a Shopify app for online shops. Its site is pentaexpress.com.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule.

## Why there is no adapter

The tracking page reads the number from its address and draws its answer on the server from an open
Oracle REST service, `app.pentaexpress.com/ords/penta_oms/penta_oms/penta?P_TRACK_NO=<number>`,
which answers an unknown number with an empty `items` list. A sibling handler on the same module,
`tracking`, answers an unknown number with `Invalid Tracking Number`.

No public source shows a found reply's fields: the page's server code is not public, the service's
generated API description names its parameters but no reply fields, and no public number shows a
known parcel. An adapter can follow once one does.

## Links

Tracking links carry the number as `tracking_id` on the tracking page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
