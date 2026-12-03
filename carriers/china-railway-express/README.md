# China Railway Express

China Railway Express waybills are tracked on the waybill search of its home page.

China Railway Express (中铁快运, CRE) is the parcel and express arm of China State Railway Group, carrying
parcels on passenger and freight trains across China. Its site is 95572.com, after its service number.

## Numbers

Its waybill search takes up to 18 letters and digits and upper-cases K and D. No public number finds a waybill,
so there is no rule.

## How it works

The home page asks `webchat/sbj/VerifyImage?yongtu=1` for a four-character picture code, whose reply opens the
session the code is kept in, then posts `data`, a JSON object with the waybill as `ticketNo`, an empty
`ticketAllNo` and the code as `tpyzm`, to `webchat/ztky/getadhcx_new`. The adapter does the same with the
session's cookie, without a browser, and reads the picture with the shared text model.

- A wrong code gets status -4; the adapter then asks a new picture, up to four, and a lookup that solves none is
  a challenge. A reading that is not four letters and digits is not sent.
- After a solved code, the reply holds one item per waybill. As on the page, only an item with code 200 and rows
  is a waybill, and anything else, such as code 4001, is one the search does not hold: not found. Rows run oldest
  first, each with the full waybill number, an operation, its time and a record for customers or, without one,
  the internal record. Another status is inconclusive.

## Notes

- The rows' times have no offset and are kept as wall clocks.
- The latest row's operation is the status, as the page shows it.
- No public number finds a waybill, so the found reply is synthetic, in the layout the page's script draws.

## Links

Its home page looks waybills up in place, so no address names one.

## Testing

Set `CHINA_RAILWAY_EXPRESS_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/china-railway-express`. The not-found check asks an invented number, or
`CHINA_RAILWAY_EXPRESS_UNKNOWN_NUMBER` when set.
