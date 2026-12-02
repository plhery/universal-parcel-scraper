# ServiCarga Miami

ServiCarga Miami (17TRACK's Servicarga Doral) runs virtual mailboxes (casilleros) in Miami and ships them to Colombia.
Its site is servicargamiami.com.

## How it works

1. `direct`: one `GET https://api-new.logisticscargo.net/searchStatusGuide?guide={number}`, as the guide search its
   tracking page frames asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracking page frames ServiCarga's tenant of DevMan Logistics Cargo (DLC), a casillero system on
  `<tenant>.logisticscargo.net`. [`dlc.ts`](dlc.ts) reads any tenant from its API base.
- A guide the forwarder does not hold leaves `states` empty or, on ServiCarga's API, answers a bare
  `{"status":false}`; "Guide not found" is not found too. Any other failure, which carries a code, is inconclusive.
- States are read as the page reads them: hidden ones are left out and the rest come newest first, each with its
  text and its notes. A date that names its zone or is a timestamp is kept as an instant; otherwise it is the
  state's wall clock or its day.
- The latest state that names an onward carrier the catalog knows gives the delivery carrier and its number.

## Limitations

- No ServiCarga guide has been seen found: the found reply is read as the page reads it, and states are staged by the
  shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows a ServiCarga guide: the tracking page only describes their shape, a branch code and a serial. So
there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The guide search takes the number only from its form, so the catalog gives no tracking link.

## Testing

Set `SERVICARGA_DORAL_TRACKING_NUMBER` (and `SERVICARGA_DORAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/servicarga-doral`.
