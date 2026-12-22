# Alibaba.com Logistics

Alibaba.com Logistics parcels use enabled universal providers. There is no dedicated adapter.

Alibaba.com Logistics (阿里巴巴国际站物流服务) is the shipping service Alibaba.com sells to buyers
on its B2B marketplace. It books lines with partners and hands parcels to a local carrier for the
last mile. It is not [AliExpress / Cainiao](../aliexpress/README.md).

## Numbers

Its numbers read `ALS` and eleven digits. ParcelsApp and 17TRACK file them under Alibaba.com
Logistics, and no other carrier prints the layout, so the rule is high confidence.

## Statuses

Rules scoped to Alibaba.com Logistics read its notices and status keys as universal providers relay
them, 17TRACK under generic transit. The first leg ("First Mile Pickup") brings the supplier's
packages to the line's warehouse: a courier assigned to collect them moves nothing yet, and
"Carrier starts delivery" is that courier's delivery to the warehouse, which signs for the package
within the hour, not the buyer's round. The rules read the clocks, courier names and towns these
notices fill in as ellipses.

ParcelsApp gives a step in Chinese, as a status key or in English from one lookup to the next, and
17TRACK relays the Chinese and the keys, so a parcel would list the step again each time. The
answers are read in ParcelsApp's English instead
([restated.ts](../../providers/shared/restated.ts)).

## Why there is no adapter

Alibaba's global tracker at track.alibaba.com reads these numbers through 17TRACK, as its channel
list shows, and gives a guest five lookups a month. Cainiao's global tracker does not know them.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
