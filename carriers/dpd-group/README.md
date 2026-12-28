# DPD

The DPD group's own name for a parcel its guest service holds that no DPD unit claims: one sent
from a country whose unit is not in the catalog, such as Slovakia or Romania, or sent from abroad
and placed in Belgium. Naming such a parcel after a country's unit would name the wrong network.
Tracked through the myDPD guest service with Belgium's business unit, which reads a parcel
wherever DPD places it, as [DPD Belgium](../dpd-be/README.md) does.

## How it works

1. `direct`: the guest API of the myDPD Android app, with `businessUnit=DPD-BE` and the
   reader's postcode when given, as for [DPD Belgium](../dpd-be/README.md#how-it-works).

- A label prints a check character after the fourteen digits. The number is taken with it, and DPD is
  asked for the fourteen digits.
- Recognition makes the same request and knows a number only when no unit claims it. The reply's
  `shipmentBUCode` must not name DPD Belux, `034`, or DPD France, `038`, whose networks claim
  what they send wherever DPD places it. DPD must place the parcel in Belgium or in a country
  without a unit that answers for it. A reply without a business unit, or with `000`, is
  inconclusive, and one without a country is unknown.
- In a country whose unit answers, such as Germany, Spain or the United Kingdom, the parcel is
  left to that unit. Without the recipient's postcode the reply names no destination, and before
  the delivery depot the parcel sits in the sender's country.

## Notes

- The catalog's countries are those where DPD has a unit, with a site of its own such as
  [dpd.com/ee](https://www.dpd.com/ee/), and the catalog has no entry for it. A forwarder's parcel
  to one of them whose reference is a DPD parcel number is handed to this entry.
- Not selectable: a reader picks a country's network. Only recognition files a parcel here.
- DPD has no unit in Denmark, Norway or Finland: its pages for them lead to PostNord, which
  collects and delivers DPD's parcels there. The group's history carries PostNord's scans, so the
  catalog lists no DPD network for those countries.
- A parcel DPD places in a country whose unit has a source of its own, at its delivery depot or
  later, names that unit as its `delivery_carrier`, as DPD Belgium's lookups do.
- With the postcode, the reply gives the delivery address, whose country is the destination, and the
  shop a parcel waits at, as for [DPD Belgium](../dpd-be/README.md#notes). Without it, the country of
  the depot that delivers is the destination.
- A clock DPD names no zone for is read in Belgian time, as under Belgium's selector.
- [DPD's map](../dpd/status.ts) stages the codes, and the codes it leaves unmapped stay so
  ([status.ts](status.ts)).

## Limitations

- The guest service gives no places without the postcode, and drops older parcels.
- No unit of its own: the history is the group's, without the delivering unit's local scans.

## Numbers

DPD's fourteen-digit parcel number, which every DPD network shares. The number only suggests
DPD, and recognition asks it. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

```sh
DPD_GROUP_TRACKING_NUMBER=... DPD_GROUP_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/dpd-group
```

Fixtures are synthetic ([fixtures/README.md](fixtures/README.md)).
