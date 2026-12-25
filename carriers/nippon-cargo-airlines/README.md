# Nippon Cargo Airlines

Nippon Cargo Airlines parcels use enabled universal providers. There is no dedicated adapter.

Nippon Cargo Airlines is the Japanese all-cargo airline of the NYK group, based at Narita, flying Boeing 747 freighters. Track123 lists it as 日本货运航空公司, with its site, www.nca.aero.

## Numbers

Its air waybills are the prefix 933, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives Nippon Cargo Airlines, and eight digits. Its site's tracking box fills the prefix in. No public page shows one, so there is no rule.

## Why there is no adapter

Its tracking runs on an IBS iCargo portal on its own site, which answers a few scripted requests and then refuses the client with HTTP 429, and no public page shows one of its air waybills.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
