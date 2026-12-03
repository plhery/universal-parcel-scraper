# HX Express

HX Express (广州汇翔国际货运代理有限公司) is a Guangzhou forwarder with a Singapore branch, running
consolidation and e-commerce parcel lines from China to Singapore, Malaysia, Vietnam, the
Philippines, Indonesia and Thailand. Its site is hx-ep.com.

## How it works

1. `direct`: one `POST https://www.hx-ep.com/wp-admin/admin-ajax.php` with the form
   `action=massActivity&user_action=tracking&billcodelist={number}`, as the homepage's tracking form sends it, with no
   cookie, nonce or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The page reads a status of 1 as a success. Any other status comes with a message; only `没有查询到该单号！` ("this
  number was not found") is not found, and other messages are inconclusive.
- The page draws each entry's number and its rows, a remark and a time. An entry that names a number must name the
  number asked.
- Rows give no zone and the lines cross several countries: a row keeps its wall clock in `local_time`, and one that
  states an offset is an instant.
- Rows carry no code. The adapter stages them by the shared wording rules, which read the Chinese remarks.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- Rows have no place. No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows an HX Express number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The form takes a consolidation number (集运单号); the
adapter takes 5 to 40 letters, digits and hyphens.

## Links

The homepage takes numbers typed into its tracking form, so no address opens one shipment.

## Testing

Set `HX_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/hx-express`. The not-found check asks an invented number, or
`HX_EXPRESS_UNKNOWN_NUMBER` when set.
