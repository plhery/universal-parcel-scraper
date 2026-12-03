# ANNTO

ANNTO parcels use enabled universal providers. There is no dedicated adapter.

ANNTO (安得智联), the logistics arm of the Midea group, stores, carries and delivers goods across China,
including last-mile delivery and installation of appliances. Its site is annto.com.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Why there is no adapter

Its waybill query on annto.com takes numbers separated by commas and looks them up without a login, as a GET
of `anapi.annto.com/api-lots/public/waybill/tracking/portal` with the numbers as `keyword`. An unknown number
gets code `"0"` and an empty `data`. Frequent lookups get code `"2"`: the page then asks
`/api-lots/public/check/captcha/pic` for a 90×30 JPEG of four letters, which the shared text model reads, and
sends its `messageId` and the answer as `code` with the search.

A found reply lists the related orders, each with its waybills and their `trackings` rows. No public number is
known to see one, so how a keyword picks among them is not known.

## Links

Tracking links carry the number as `orderNoFormMain` on its order page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
