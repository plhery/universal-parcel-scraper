# Etihad Cargo

Etihad Cargo parcels use enabled universal providers. There is no dedicated adapter.

Etihad Cargo is the cargo division of Etihad Airways, the Abu Dhabi airline, carrying freight in its passenger aircraft and on its own freighters. ParcelsApp lists it as Ethihad Cargo and Track123 as 阿联酋阿提哈德航空, with its site, www.etihadcargo.com.

## Numbers

Its air waybills are the prefix 607, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives Etihad Airways, and eight digits. Its [customs requirements guide](https://www.etihadcargo.com/content/dam/eag/egcmc/etihadcargo/global/pdf/ACI-customs-requirements.pdf) shows one in an example message; that example is kept quarantined in [numbers.json](numbers.json), and there is no rule.

## Why there is no adapter

Its tracking page posts JSON (`shipmentPrefix`, `masterDocumentNumber` and `language`) to `https://www.etihadcargo.com/ada-services/eycargo-trackntrace/v1/track-and-trace` and reads `response.awb`. Akamai's bot check covers that path: it resets a script's request and answers a headless browser HTTP 403, although the page itself loads, so no reply has been seen. An adapter needs a browser that passes the check.

The catalog checks its careers site, careers.etihad.com, because the cargo site turns away most scripted clients.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
