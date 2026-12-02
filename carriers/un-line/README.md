# Un-line

Un-line (Global Un-line Express) parcels use enabled universal providers. There is no dedicated adapter.

Un-line is a Hong Kong courier with offices in the United Arab Emirates and the United Kingdom. Its site is
un-line.com.

## Why there is no adapter

Its tracker answers without a session or CAPTCHA: `NewTrack.asp` posts the numbers, one per line, as `WLYD` to
`tech_Track.asp` over plain HTTP, and the page names an unknown number with "Invalid number / data not currently
available". The site's HTTPS certificate is self-signed. No public page shows an Un-line number, so a found reply
has not been seen.

## Links

Its tracker takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
