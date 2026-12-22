# Kimigo

Kimigo brings Temu and Pinduoduo parcels from China to Kazakhstan. It has no website of its own:
[MyPoint](https://mypoint.kz/tracking), the pickup network that hands its parcels out, tracks them.

## Numbers

MyPoint's page says a Kimigo number starts with `JY` or `GR`. Its script reads `JY`, two digits, the day
as `YYMMDD`, `S` and six digits, which no other carrier prints and which names Kimigo. It also reads `GR`
and thirteen digits. MyPoint answers any such code, real or not, with "On the way", so nothing confirms
one and it gets no rule. The adapter asks for it when Kimigo is chosen, as for a shop's order number.

## Retrieval

The adapter reads `mypoint.kz/api/v1/tracking/<number>` as the page does, without a session. The reply
carries the order's stage and the steps it went through as codes, worded as the English page shows them.

MyPoint often does not date the "On the way" step. It then has no row in the history, and the result still
names the stage. A reply without a single date is no history: that is what any `GR` code gets.

The pickup point counts once the parcel waits there or was collected. A parcel on its way already names
one, and MyPoint can redirect it to another.

## Limitations

Points in Almaty and its region do not report to MyPoint yet, and others can be late to, so a parcel can
be ready while MyPoint still says it is on the way. The shop's app says so first.

No public page shows a Kimigo number, so the fixture of a waiting parcel is synthetic.

## Links

`mypoint.kz/tracking/<number>` looks one number up, also under `/kk/`, and the library reads the number
from that address.

## Testing

```sh
KIMIGO_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/kimigo/adapter.live.test.ts
```
