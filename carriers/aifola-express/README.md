# Aifola Express

Aifola Express parcels use enabled universal providers. There is no dedicated adapter.

Aifola Express Ltd, at the Magufuli bus terminal in Mbezi, Dar es Salaam, carries passengers and
parcels by bus between Dar es Salaam and Kigoma. It is on the Tanzania Communications Regulatory
Authority's [register of postal and courier licences](https://www.tcra.go.tz/services/licenses/pc).

## Numbers

Its parcel references are on the SMS and the receipt given when a parcel is registered. No public
page shows one; the form's example is a placeholder, so there is no rule.

## Why there is no adapter

The tracking page is a GET form whose results the server renders, in Kiswahili unless English is
chosen. The full details of a parcel need a code sent by SMS to its sender or recipient. With no
public reference, what it shows for a parcel is unknown. [SATCO Express](../satco-express/README.md)
runs the same Otapp tracker, with the same form and the same SMS check, so one adapter could serve
both.

## Links

`aifolaexpress.co.tz/track?ref=<reference>` opens one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
