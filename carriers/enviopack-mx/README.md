# Envíopack México

Envíopack México parcels are tracked on its own tracker.

Envíopack México is the Mexican operation of the Argentine logistics operator Envíopack
(`enviopack-ar`): fulfilment, last-mile delivery and national transport. Its tracker runs the
Argentine tracker's script against a backend of its own, `api-mx.enviopack.com`.

## Numbers

No public page shows an Envíopack México number, so there is no rule. The adapter takes 5 to 40
letters and digits with a digit; the tracker's form asks for at least five characters.

## How it works

The adapter is [Envíopack Argentina's](../enviopack-ar/README.md), asking
`GET api-mx.enviopack.com/tracking/<number>` as the Mexican tracking page does. The replies, the
not-found message and the way they are read are the same; a scan's year is read from the day
after the lookup in Mexico City, and a courier is named when the catalog knows it in Mexico. A
number is asked of one country's API only, since each tracker reads its own.

## Notes

- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads.

## Links

The tracker takes the number as its path, so `tracking.enviopack.com.mx/<number>` opens one
shipment.

## Testing

Set `ENVIOPACK_MX_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/enviopack-mx`. The not-found check asks an invented number,
or `ENVIOPACK_MX_UNKNOWN_NUMBER` when set.
