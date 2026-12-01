# Global Express Logistics

Global Express Logistics parcels use enabled universal providers. There is no dedicated adapter.

Global Express Logistics, a branch of Global Emergency Medical Services Limited, collects and
delivers parcels in Dar es Salaam the same or the next day and carries them to Arusha, Mwanza,
Zanzibar and other towns across Tanzania. It is on the Tanzania Communications Regulatory
Authority's [register of postal and courier licences](https://www.tcra.go.tz/services/licenses/pc).

## Numbers

No public page shows one of its tracking numbers. The form's example is a placeholder, so there is
no rule.

## Why there is no adapter

The tracking page asks `/api/track/<number>` for JSON and shows the parcel's milestones. With no
public number to check its replies against, there is no adapter; that service is the lead for one.

## Links

`globalexpress.co.tz/tracking?number=<number>` opens one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
