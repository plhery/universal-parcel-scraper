# Silk Way West Airlines

Silk Way West Airlines shipments use enabled universal providers. There is no dedicated adapter.

Silk Way West Airlines is Azerbaijan's cargo airline, flying freighters from Baku between Asia and Europe. Its
site, silkwaywest.com, tracks its air waybills.

## Numbers

Its air waybills are the prefix 501 and eight digits. The tracking page's only public example has left the tracker,
so it stays quarantined and there is no rule.

## Why there is no adapter

The tracking page opens ENXT's tracker in a frame, `sww.enxt.solutions/enxt/iframe/track-and-trace/501-<serial>`,
which reads `GET sww.enxt.solutions/api/TrackAndTrace/501-<serial>`, an open JSON lookup without a session or
CAPTCHA. An unknown waybill gets HTTP 404. No public number is known to see a found reply.

## Links

ENXT's tracker opens a waybill from its address, with the prefix and serial joined by a hyphen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
