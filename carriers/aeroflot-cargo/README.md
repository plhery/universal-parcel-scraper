# Aeroflot Cargo

Aeroflot Cargo parcels use enabled universal providers. There is no dedicated adapter.

Aeroflot Cargo is the cargo service of Aeroflot, Russia's flag carrier, based at Moscow Sheremetyevo. It sells cargo space on Aeroflot flights. Track123 lists it as 俄罗斯航空公司 (Aeroflot).

## Numbers

Its air waybills are the prefix 555, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Aeroflot, and eight digits. The one public sample fails its check digit and is quarantined in `numbers.json`. Every airline's waybills share the format, so there is no rule.

## Why there is no adapter

Aeroflot no longer offers a public air waybill tracker: its old cargo tracking page is gone, and aeroflot.ru answers curl with a 503 JavaScript challenge.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
