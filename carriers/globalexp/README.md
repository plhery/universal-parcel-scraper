# Global Express

Global Express parcels use enabled universal providers. There is no dedicated adapter.

Global Express (全球捷运国际快运有限公司) collects parcels in Hong Kong, trucks them to the Guangzhou border,
clears them into mainland China and hands them to ZTO for delivery.

## Numbers

Kuaidi100's example number is GX, twelve digits and JY, and its test number JY, twelve digits and GX: the
firm's initials, Global eXpress and 捷运 (Jieyun), around the digits. No other carrier's rule takes either
shape, so a low rule offers Global Express for both. The tracker no longer held the test number's order, so
it is kept as quarantined evidence. The samples and their sources are in [`numbers.json`](numbers.json).

## Why there is no adapter

Its domain, global-express168.com, points at no server, and no other site of the company is known. The
catalog marks it as having no official page, so readers get no link to it and the weekly canary skips it.

## Notes

`statuses.json` keeps the wordings its own tracker showed, with their stages.

## Links

`www.global-express168.com/search_kuai_di/search/orderid/<number>` opened one order, and the library still
reads the number from that address.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
