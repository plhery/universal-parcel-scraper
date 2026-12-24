# Jetpak

Jetpak is a Nordic time-critical courier, same day by air and road and next day, in Sweden,
Norway, Denmark and Finland. Its site is jetpak.com.

## Numbers

Its tracker says booking references start with `JET` or `999`. No length is published, its
tracker has found no public reference, and `999` is also an airline's air waybill prefix, so there is
no rule.

## How it works

1. `direct`: one GET, as the tracking page at `https://my.jetpak.com/app/en/track` sends it, with no
   sign-in, cookie or CAPTCHA: the reference, upper case, as `awbNumber` and `en` as `languageCode`
   to `https://my.jetpak.com/api/extbooking/v1/trackandtrace/shipments/bookinginfo`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

A reference the tracker does not hold gets HTTP 200 with an empty body, which is not found. A found
booking carries its reference, a status, its transport plan's events and the planned delivery. A
booking naming another reference is inconclusive.

The reply layout comes from the fields the tracking page's script reads: no public reference has shown
a found reply, so the parser has been checked against synthetic replies only.

## Notes

- The page lists the plan's events Jetpak reported, and the proof of delivery; the adapter reads the
  same, with the event's English name when the tracker gives one, its transfer point and the time it
  was reported. Planned events that have not happened are left out.
- Event names are free text, staged by the shared wording rules. The proof of delivery is a delivery,
  and so is the booking's delivered status, the one status code the page's script names.
- A time without an offset is kept as its wall clock in `local_time`; one with an offset is an
  instant.
- The planned latest delivery time is the delivery estimate until the booking is delivered.
- The booking's delivery address gives the recipient's name, address and country, and its pickup
  address the sender's name. The weight is in kilograms, as the page shows it.
- The booking also carries the sender's address, both addresses' door codes, its customer reference
  and proof-of-delivery photos and signatures. The parser reads none of them.

## Links

The tracker's address carries the booking reference after `track/awb/`. Its addresses for a
consignment's hash come from notification e-mails and are not read. A `?sscc=` address names a
package: the page asks `.../shipments/package/{id}/awbnumber` for its booking reference, which also
answers an empty 200 for a package it does not hold. The adapter does not ask it, as no public package
number has been seen.

## Testing

Set `JETPAK_TRACKING_NUMBER` (and `JETPAK_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/jetpak`.
