# Somali Post

Somali Post parcels use enabled universal providers. There is no dedicated adapter.

Somali Post is the national post of Somalia. Its site is posta.so.

## Numbers

Its items carry UPU S10 numbers ending `SO`, which postal detection reads. No public page shows one,
so there is no rule of its own.

## Why there is no adapter

Its tracking page checks the S10 check digit and then fetches JSON from `/api/track/{number}` on posta.so, a lead for an adapter. No public page shows a number to build it against.

## Links

Its tracking page does not read a number from its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
