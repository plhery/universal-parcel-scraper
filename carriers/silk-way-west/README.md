# Silk Way West Airlines

Silk Way West Airlines is Azerbaijan's cargo airline, flying freighters from Baku between Asia and Europe. Its
site, silkwaywest.com, tracks its air waybills. Select Silk Way West explicitly and enter the air waybill with its 501
prefix, or the eight-digit serial.

## Numbers

Its air waybills are the prefix 501 and eight digits. The tracking page's only public example has left the tracker,
so it stays quarantined and there is no rule.

## Retrieval

The tracking page opens ENXT's tracker in a frame, `sww.enxt.solutions/enxt/iframe/track-and-trace/501-<serial>`. The
adapter makes the frame's two open JSON requests, without a session or CAPTCHA. `GET /api/TrackAndTrace/501-<serial>`
names the waybill and its routing; a reply naming another waybill is indeterminate. An unknown waybill gets ENXT's
`application/problem+json` HTTP 404, which the frame shows as "This AWB does not exist" and the adapter reads as not
found; any other 404 is a schema failure. `GET /api/Messages/GetFSUData` then lists the status updates, each with a
Cargo-IMP code, an HTML wording, its station and a time. A waybill without updates is indeterminate.

The times carry no offset, so they stay the station's wall clock. Updates are listed newest first and staged from
their Cargo-IMP code. The routing, flights and CO2 estimate are not kept, nor the weight, which has no unit in the
reply or on the page.

## Limitations

No public waybill is known, so the found replies' layouts come from the frame's script and the tests read synthetic
replies. The time format and Silk Way West's own wordings are unconfirmed.

## Links

ENXT's tracker opens a waybill from its address, with the prefix and serial joined by a hyphen.

## Testing

`SILK_WAY_WEST_TRACKING_NUMBER=… SILK_WAY_WEST_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/silk-way-west`
