# Air France KLM Martinair Cargo

Air France KLM Martinair Cargo is the joint cargo business of Air France, KLM and Martinair in the Air France-KLM group,
run from Paris-Charles de Gaulle and Amsterdam Schiphol. It sells the holds of Air France and KLM flights and the group's
freighters, and tracks the air waybills of all three on its myCargo site.

## Numbers

Its air waybills are the prefix 057 for Air France, 074 for KLM or 129 for Martinair, as
[IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf)
gives them, and eight digits, the last the first seven's remainder by seven. Enter the whole waybill: the serial alone
does not name the airline. Another carrier's eleven digits can begin with these prefixes too, so detection only suggests
the group, and opt-in browser recognition asks its tracker.

## How it works

1. `trawl`: the browser service opens the [search page](https://www.afklcargo.com/mycargo/shipment/singlesearch) and has it
   ask `GET https://www.afklcargo.com/mycargo/api/tnt-api/shipments/<waybill>`, the request of the page of one shipment.

Akamai guards that request. It resets it, without an answer, from any client whose visit it has not accepted, and accepts a
visit only once a pointer has moved on the page: neither plain HTTP nor an idle browser gets through. The
[helper](../../trawl/README.md) moves the pointer and asks once Akamai's cookie says the visit is accepted. A visit it does
not accept in time is a challenge.

A 412 or a 404 is a waybill without information, as the page words both, so it is not found. The tracker drops shipments
after some months.

## Notes

- A milestone is a Cargo-IMP code, which [statuses.json](statuses.json) files with the page's wording. Its time carries the
  station's offset. A milestone listed without a time is still to come.
- Stations report late and number their milestones out of order, so the times order the history.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md). A discrepancy concerns some pieces and changes no stage.
- The expected date is the tracker's estimate of when the goods can be picked up at the destination airport. Once they can,
  the result names the warehouse instead, unless the goods go on by truck to the consignee.

## Limitations

- Transfers between airlines, discrepancies and planned flights rest on the page's own scripts and synthetic replies.
- Origin, destination, pieces and contents are not kept.
- The canary checks the group's Martinair site, www.martinair.com, because www.afklcargo.com turns away most scripted clients.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/air-france-klm-cargo/adapter.live.test.ts
```

It asks a public sample and an invented waybill. Set `AIR_FRANCE_KLM_CARGO_TRACKING_NUMBER` and
`AIR_FRANCE_KLM_CARGO_UNKNOWN_NUMBER` outside the repository for others.
