# Ecohai

Ecohai (エコ配), part of CBcloud, is an urban courier based in Tokyo that delivers
nationwide, carrying cross-border imports for forwarders and handing parcels outside its network to
Japan Post. TracX Logis names it as a delivery partner. Its site is ecohai.co.jp, and its tracking page,
client.ecohai.co.jp/tracking, asks a service of CBcloud's delivery platform.

## How it works

1. `direct`: one `GET https://delivery.api.pickgo.cb-cloud.com/api/consumer/v1/ecohai/tracking_numbers/{number}`, as
   the tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold gets HTTP 404 with `{"title":"not_found"}`: only that is not found. Another
  refusal with a title is inconclusive; any other status is the route failing.
- The page shows the parcel's rows with their store, day and time. It names three wordings, which the adapter stages:
  the delivery, お客様にお荷物をお届け致しました; 持ち戻り, the parcel brought back; and a row that ends with a
  redelivery link, whose link the page and the adapter drop from the text. Other rows take the shared wording rules,
  which read Sagawa's labels, such as 配達中, and no other Japanese wording.
- As the page does, a delivery row older than the newest 持ち戻り row is left out.
- Rows give no zone: each keeps its wall clock in `local_time`. A row whose time is not a clock keeps its day.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script reads, and its date format is
  not seen. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

Its numbers have twelve digits with the same check digit as Japan Post's, Yamato's and Sagawa's, so there is no rule
and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.
The adapter takes twelve digits, without spaces or hyphens.

## Links

The tracking page takes numbers in its form, so no address opens one parcel.

## Testing

Set `ECOHAI_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/ecohai`. The not-found check asks an invented number, or
`ECOHAI_UNKNOWN_NUMBER` when set.
