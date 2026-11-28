# Flying Parcel

Flying Parcel (飞翔快递, flyingparcel.ca) ships parcels from Vancouver to China by air, clears them
through Chinese customs and hands them to a courier in China. Tracked through the service its
tracking page asks.

## How it works

1. `direct`: one `POST https://flyingparcel.ca/usr2/status` with the number in a JSON list, as the
   tracking page sends it. It needs no cookie, token, account or browser. The reply lists each
   waybill with the courier in China, its number and the rows, newest first.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- `code` 200 with an empty list is the service's answer for a number Flying Parcel has no waybill
  under. Another code is inconclusive; a list without the number asked, a page in place of JSON or a
  non-200 reply is a failure, never not found.

## Notes

- Neither the reply nor the page states a zone, so each row keeps its wall clock alone.
- The rows are Flying Parcel's own short wordings, which `statuses.json` stages; the page's captions
  under them give the wordings it has for holds, customs and the hand-over in China. A hold for
  traffic or epidemic controls is a notice without a stage.
- The captions name a contact with a phone and are not read. A clause that names a person or gives a
  phone would be left out of a row.
- The courier in China and its number are kept when the reply names a courier whose own rules offer
  that number.

## Limitations

- No place, delivery estimate, weight, service, sender or recipient.
- The rows end at the hand-over to the courier in China, whose delivery is tracked under its own
  number.

## Numbers

The public sample is Kuaidi100's test number, FX, seven digits and VAN. No detection rule offers
Flying Parcel and the adapter answers explicit selection. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/flyingparcel` tracks Kuaidi100's test number, or the number in
`FLYINGPARCEL_TRACKING_NUMBER`, and checks an invented number, or the one in
`FLYINGPARCEL_UNKNOWN_NUMBER`, reads as not found.
