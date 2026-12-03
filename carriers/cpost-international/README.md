# Cpost International

Cpost International parcels use enabled universal providers. There is no dedicated adapter.

Cpost International is the post of Curaçao: letters, parcels, ExpressPost, stamps and the PuntoMio shipping address
service. Its site is cpostinternational.com, and its tracker is tracking.cpostinternational.com.

## Numbers

Its items carry UPU S10 numbers ending `CW`, which postal detection reads. No public page shows one, so there is no
rule of its own.

## Why there is no adapter

The tracker's lookup, `POST /api/tracking` with the number and a service type, answers only with the token of a
reCAPTCHA checkbox the visitor ticks; without one it asks to complete the verification.

## Links

The tracker reads `tracking_number` from its address and fills it in, so
`tracking.cpostinternational.com/?tracking_number={number}` opens the lookup for one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
