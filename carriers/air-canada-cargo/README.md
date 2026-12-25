# Air Canada Cargo

Air Canada Cargo parcels use enabled universal providers. There is no dedicated adapter.

Air Canada Cargo is the cargo division of Air Canada, Canada's flag carrier, headquartered in Montreal with its main cargo hub at Toronto Pearson. It carries freight on Air Canada's passenger flights and its own freighters. Track123 lists it as 加拿大航空公司 (Air Canada), with the site aircanada.ca.

## Numbers

Its air waybills are the prefix 014, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Air Canada, and eight digits. `numbers.json` holds one from a USDA APHIS inspection report. Every airline's waybills share the format, so there is no rule.

## Why there is no adapter

Its tracker's API needs AWS SigV4 signing with Cognito guest credentials and sits behind Akamai, which refused unsigned scripted requests.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
