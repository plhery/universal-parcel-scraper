# SortHub

SortHub parcels use enabled universal providers. There is no dedicated adapter.

SortHub (SORT HUB PTY. LTD.), in Melbourne's west, is the parcel sorting and dispatch hub of Mercury
Retail Group, the company behind the online retailer The Nile. It tracks the parcels the group's
retail clients send through it. Its tracker is at track.sorthub.com.

## Numbers

Its tracker gives no layout or example, and no public number is known, so there is no rule.

## Why there is no adapter

The tracker is a server-rendered page without a login or CAPTCHA. Its form posts the number to `/track`, which
redirects to `/track/<number>`; an unknown number gets HTTP 404 with "Tracking ID <number> not found". No script asks
a JSON service, and the page answers the same HTML when JSON is asked for. Its stylesheet names the parts of a found
page, shipments with a status badge and dated events, but their markup only shows for a found number, and no public
number is known to see one.

## Links

Tracking links carry the number in the path after `/track/`.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
