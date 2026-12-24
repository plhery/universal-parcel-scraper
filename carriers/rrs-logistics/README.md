# RRS Logistics

RRS Logistics orders are tracked on its own order search.

RRS (日日顺供应链), part of the Haier group and based in Qingdao, delivers and installs large items such as
appliances and furniture across China. Its site is rrswl.com.

## Numbers

Its order search takes order and waybill numbers; the page accepts several only when each is a B2C number of
ten digits starting with 6, 7 or 8, or of twelve starting with 7. The numbers kuaidi.com's RRS page lists are
ten and twelve digits; many carriers print those shapes, so no rule offers RRS.

## How it works

The order search page at rrswl.com/order/searchLishi asks `/user/orderSearchCode` for a four-digit picture code,
whose reply opens the session the code is kept in, then posts the number, an empty type and the code to
`/order/searchOrder`. The adapter does the same with the session's cookies, without a browser, and reads the
picture with the shared text model.

- A wrong or spent code gets `{flag: false, obj: null}` and a message about the code; the adapter then asks a new
  picture, up to four, and a lookup that solves none is a challenge. A reading that is not four digits is not sent.
- After a solved code, `obj.flag` E or F is a number the search does not hold: not found. A found order carries its
  status and its rows, oldest first, each with a message and a time. Several orders for one number come in a map
  by number, with their statuses beside it. Another refusal is inconclusive.

## Notes

- The rows' times have no offset and are kept as wall clocks.
- The courier's round names the courier with a mobile, and a branch's arrival its phone: both are kept, and a row
  is staged without them, as for [360 Zebra](../360zebra/README.md). The courier and a named signer are result
  fields.
- B2C rows carry a stage heading the page shows when it changes. The heading stands in for an empty message, and
  stages a row whose message the shared wording rules leave without one.
- The found reply in the tests is synthetic, in the layout the page's script draws.

## Links

Its order search looks numbers up in place, so no address names one.

## Testing

Set `RRS_LOGISTICS_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/rrs-logistics`. The not-found check asks an invented number, or
`RRS_LOGISTICS_UNKNOWN_NUMBER` when set.
