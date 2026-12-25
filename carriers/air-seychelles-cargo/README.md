# Air Seychelles Cargo

Air Seychelles Cargo parcels use enabled universal providers. There is no dedicated adapter.

Air Seychelles Cargo is the cargo service of Air Seychelles, the national airline of Seychelles, based at Seychelles International Airport on Mahé. It sells cargo space on Air Seychelles flights. Track123 lists it as 塞舌尔航空 (Air Seychelles).

## Numbers

Its air waybills are the prefix 061, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Air Seychelles, and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The site answers scripted requests with a Vercel bot checkpoint (HTTP 429), and its tracking API works only inside a browser that has passed it and a reCAPTCHA.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
