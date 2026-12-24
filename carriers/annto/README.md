# ANNTO

ANNTO orders and waybills are tracked on the waybill query of its order page.

ANNTO (安得智联), the logistics arm of the Midea group, stores, carries and delivers goods across China,
including last-mile delivery and installation of appliances. Its site is annto.com.

## Numbers

Its waybill query takes ANNTO order numbers, waybills and its customers' order numbers. The corpus
holds an eight-digit customer order number from Kuaidi100's ANNTO page. Digits alone match many
other carriers' numbers, so there is no rule.

## How it works

The order page asks `anapi.annto.com/api-lots/public/waybill/tracking/portal` with the number as `keyword`,
without a login, and the adapter does the same.

- A known number gets code `"0"` and its related orders, each with its customer order number and its waybills,
  or rows of its own. The adapter reads the waybill the number names; for an order number, every waybill of
  that order; and when the number names none of them, every related order, as the page lists them all.
- An unknown number gets code `"0"` and no orders: not found.
- After frequent lookups the query answers code `"2"`. The page then asks `check/captcha/pic` for a 90×30 JPEG
  of four capitals and sends its `messageId` and the answer as `code`. The adapter reads the picture with the
  shared text model and tries up to four pictures; a lookup that solves none is a challenge.
- Each row has a stage code, which the page draws as a heading, a time, and a remark shown under it. A row
  without a remark takes its description, or the heading.

## Notes

- The rows' times have no offset and are kept as wall clocks.
- With one waybill, its status is the status, as the page shows it; with several, the latest row.
- A waybill of another courier, such as YTO, names it: that courier and its number are the delivery carrier's when
  the number is one it issues and the parcel has no other waybill.
- The remarks name the courier of the round with their phone, the point a parcel waits at and who took it. They are read
  when the rows are one parcel's.
- The public number's order has one waybill with one row, so a synthetic reply in the layout the page's script
  draws covers several orders, waybills and rows.

## Links

Tracking links carry the number as `orderNoFormMain` on its order page.

## Testing

Set `ANNTO_TRACKING_NUMBER` outside the repository for a found order or waybill and run
`npm run test:carriers:live -- carriers/annto`. The not-found check asks an invented number, or
`ANNTO_UNKNOWN_NUMBER` when set.
