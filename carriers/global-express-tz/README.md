# Global Express Logistics

Global Express Logistics, a branch of Global Emergency Medical Services Limited, collects and
delivers parcels in Dar es Salaam the same or the next day and carries them to Arusha, Mwanza,
Zanzibar and other towns across Tanzania. It is on the Tanzania Communications Regulatory
Authority's [register of postal and courier licences](https://www.tcra.go.tz/services/licenses/pc).

## How it works

1. `direct`: `GET https://globalexpress.co.tz/api/track/<number>`, the lookup the tracking page's script reads,
   with the number in the tracker's form, `GEL-2026-000001`. It needs no cookie or token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: `ok` and `parcel`, with the number, a status code and its label, the parcel's contacts and
  places, and its history oldest first, each row a status code, a label, a courier's note, a place and an
  instant in UTC. The number must be the one asked.
- A number the tracker does not hold gets HTTP 404 with a message naming it. Only that answer is not found.
  Another message is inconclusive, another status or a 404 page without the message is a tracker out of
  service, HTTP 403 or a verification page is a challenge, and a reply that is not the expected JSON is a
  schema failure.

## Numbers

Numbers are GEL, the year and a six-digit sequence; the tracker reads them only with their hyphens, which the
adapter adds. The only public number is the example the tracking form prints, so there is no rule.

## Notes

- Rows are staged by their status code, from the codes the page's script names; the parcel's own code leads.
- The place it is delivered to, the courier with their phone once they have the parcel, and who received it with
  the confirmation's note are read, under the page's own labels. A history row's note is free text that can hold
  a telephone number, so it is not read; nor are the customer and the company, whose part the page does not say.
- Numbers run in sequence, so tests never send an invented one: the parcel reply is checked against a synthetic
  reply with a number years ahead of the series.

## Links

`globalexpress.co.tz/tracking?number=<number>` opens one parcel.

## Testing

Run `npm run test:carriers:live -- carriers/global-express-tz`. It reads the tracking form's example unless
`GLOBAL_EXPRESS_TZ_TRACKING_NUMBER` names another number, and checks the tracker's unknown-number message with a
public China Post sample. Set `GLOBAL_EXPRESS_TZ_UNKNOWN_NUMBER` outside the repository to check that answer
through the adapter.
