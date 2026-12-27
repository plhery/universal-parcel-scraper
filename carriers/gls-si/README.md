# GLS Slovenia

GLS Slovenia is the GLS group's network in Slovenia. It tracks its national parcel numbers,
10 digits or 11 written with a leading zero, and GLS's international parcels that pass through
Slovenia, through the group's tracking service under Slovenia's own path.

## How it works

1. `direct`: the anonymous `rstt029` overview at
   `https://gls-group.eu/app/service/open/rest/SI/en/rstt029`, the request GLS Slovenia's
   tracking page makes, then the scans its own tracker, GLS Online, lists at
   `https://online.gls-slovenia.com/tt_page.php?tt_value=<number>`. An overview request that fails to reach GLS,
   or hangs, is sent once more within the lookup budget.

- GLS Slovenia's national numbers exist only under its own path: the group path that
  [gls-de](../gls-de/README.md) asks answers them with `E000` or `E206`. The lookup is
  [gls-hu](../gls-hu/README.md)'s, set to this country, and reads the reply the same way: one
  row whose `tuNo` is the whole requested number, its progress bar read by gls-ch's parser, and
  only GLS's own `E000` and `E206` on an HTTP 404 not found. GLS Online's scans are read as
  gls-hu reads them; without them the status is marked `summary_only`.
- Links to `gls-group.com/SI/` or `gls-group.eu/SI/` name this carrier, whatever the number,
  since that page tracks the same parcels as the adapter.

## Detection and recognition

GLS Slovenia numbers its national parcels in ten digits from 70, as the archived parcels in
[numbers.json](numbers.json) show, so `gls-si-1` suggests it for them at low confidence. Other
carriers' numbers fill that range too, so recognition asks GLS Slovenia about such a number
beside the others when the lookup comes from Slovenia, and otherwise, or without a
country, only once every other candidate has missed it, as it asks GLS Hungary. The same
number written in eleven digits with a leading zero is left to GLS's international
numbers, which share that shape.

## Limitations

- No delivery estimate before the parcel is out on its round: the group's detail request needs
  the recipient's postcode, which this carrier does not ask for. GLS Online gives the round's
  window, the weight and the locker or ParcelShop with its hours, as for
  [GLS Hungary](../gls-hu/README.md).
- GLS Online answers only the network's own numbers: an international parcel that passes
  through gets the overview's status alone.
- A 12-digit number, the 11 digits with GLS's check digit, is not taken: the overview answers
  it with the 11-digit parcel, which the lookup cannot bind to the number asked.

## Testing

`npm run test:carriers:live -- carriers/gls-si`
