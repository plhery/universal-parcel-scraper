# Etihad Cargo

Etihad Cargo is the cargo division of Etihad Airways, the Abu Dhabi airline. It carries freight in the airline's passenger
aircraft and on its own freighters, and tracks its air waybills on www.etihadcargo.com.

## Numbers

Its air waybills are the prefix 607, which IATA's
[SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf)
gives Etihad Airways, and eight digits, the last the first seven's remainder by seven. Enter the whole waybill: the serial
alone does not name the airline. Another carrier's eleven digits can begin with 607 too, so detection only suggests the
airline, and opt-in browser recognition asks its tracker.

## How it works

1. `trawl`: the browser service opens the [Track Shipment page](https://www.etihadcargo.com/en/e-services/track-shipment)
   and has it post the waybill to `https://www.etihadcargo.com/ada-services/eycargo-trackntrace/v1/track-and-trace`, the
   request of the page's own search.

Akamai guards that request as it guards [Air France KLM Cargo's](../air-france-klm-cargo/README.md): it accepts a visit only
once a pointer has moved on the page, and the [helper](../../trawl/README.md) asks once the visit is accepted. A visit it
does not accept in time is a challenge.

A waybill the tracker does not hold is a 400 with its own error code, "No records found". Any other 400 is an error.

## Notes

- A milestone has a Cargo-IMP code, which [statuses.json](statuses.json) files with the tracker's wording, and its
  station's clock without an offset. The reply's own order, newest first, orders the history.
- A booking made after the goods were received moves them to a later flight and changes no stage.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md).
- A flight still to depart becomes a planned event until the goods can be picked up.
- A milestone's point is its airport's position, which the reply states with the flights.
- The product the goods were booked under, such as `Specialized Commodities`, is the service.

## Limitations

- Transfers between airlines, discrepancies and planned flights rest on Cargo-IMP's codes and synthetic replies.
- Origin, destination, pieces and contents are not kept.
- The canary checks the airline's careers site, careers.etihad.com, because the cargo site turns away most scripted clients.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/etihad-cargo/adapter.live.test.ts
```

It asks a public sample and an invented waybill. Set `ETIHAD_CARGO_TRACKING_NUMBER` and `ETIHAD_CARGO_UNKNOWN_NUMBER`
outside the repository for others.
