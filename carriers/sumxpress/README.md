# Sumxpress

Sumxpress (速玛物流), based in Shenzhen, runs parcel lines for online sellers to Australia, some handed to Australia
Post's eParcel service. Its site is sumxpress.com.

## How it works

1. `direct`: one `POST https://oms.sumxpress.com/api/v1/query-tracking2` with `{"ids": [number]}`, the request the
   query page on its order system, `oms.sumxpress.com/#/query`, makes. No sign-in, session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- An empty `data` list is the answer for a number the system does not hold. Any code but 200 is an unfinished lookup.
- The system finds an order under its waybill number, the customer's reference or the onward number. Only an order
  that holds the number asked is read, and a number two orders share answers neither.
- States are codes. The page words them from a dictionary that needs a sign-in, so a guest sees the code too. The
  codes its script names, `received` (at the warehouse) and `transporting`, stage the order and its rows; other rows
  are staged by the shared wording rules. Rows the firm withdrew (`deleted`) are left out.
- Rows keep their instant when the time carries an offset, and their wall clock when it does not.
- The page also shows the customer's code and reference and the order's attachments; none is read.

## Limitations

- No Sumxpress order has been seen found under a public number: the found reply is read as the page's scripts read
  it. The live check covers the route and its not-found answer.
- The onward number, Australia Post's for an eParcel handover, is not followed. No delivery estimate or destination.

## Numbers

Parcels handed to Australia Post carry its number too. No public page shows one of its numbers, so there is no rule
and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier
name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

Tracking links carry the number as `trackingNo` in the address fragment of its query page, which looks it up.

## Testing

`SUMXPRESS_TRACKING_NUMBER=… SUMXPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/sumxpress`
