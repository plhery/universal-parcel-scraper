# Posta Uganda

Posta Uganda parcels use enabled universal providers. There is no dedicated adapter.

Posta Uganda is the national post of Uganda. Its site is ugapost.co.ug, and its e-Posta portal is on eposta.ug.

## Numbers

Its items carry UPU S10 numbers ending `UG`, which postal detection reads. No public page shows one,
so there is no rule of its own.

## Why there is no adapter

Its e-Posta portal's public Mail Tracking page sends the number by PUT to `api.prod.epostasys.ug/mail/tracking/{number}`, a lead for an adapter. No public page shows a number to build it against. Its main site's EMS Tracking link opens the EMS Cooperative's tracker.

## Links

Its tracking page does not read a number from its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
