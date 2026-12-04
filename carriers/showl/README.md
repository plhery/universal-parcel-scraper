# Showl

Showl parcels use enabled universal providers. There is no dedicated adapter.

Showl (森鸿国际物流), based in Shenzhen, runs cash-on-delivery parcel lines for online sellers to Southeast
Asia, Japan, Europe and the Gulf. Its site is showl.com.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Why there is no adapter

Its tracker on oms.showl.com, which the site's tracking page embeds, posts `billno`, `bill_type` (international or
domestic) and `number_type` (waybill, transfer or order number) to `Tracking/Trace` without a login, cookie or
CAPTCHA. The server answers with HTML the page puts in place unread, so the page's script does not show a found
reply's layout. An unknown number gets "【number】 No Record" and a note that only orders placed in the last 120 days
are found. No public number is known to see a found reply.

## Links

Its tracker looks numbers up in place, so no address names one.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
