# HuaHang Express

HuaHang Express parcels use enabled universal providers. There is no dedicated adapter.

HuaHang Express (华航吉运) is a Chinese logistics company whose site, www.hhjy56.cn, has a waybill query box on its homepage. 17TRACK, AfterShip, Ship24, Track123 and TrackingMore list it as HUAHANG EXPRESS, with its site.

## Numbers

No public page shows one of its tracking numbers or states their layout, so there is no rule.

## Why there is no adapter

Its homepage waybill box takes up to 40 numbers. It posts them to `/Trajectory/selectAll/<numbers>`,
joined by commas, and would show each waybill's `rows` (`track_date`, `track_location`, `track_content`).
That request answers HTTP 500 for any number, because the site cannot reach its own database.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
