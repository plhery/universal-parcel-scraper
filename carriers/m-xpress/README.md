# M Xpress

M Xpress parcels use enabled universal providers. There is no dedicated adapter.

M Xpress (M Xpress Sdn Bhd), formerly Sure-Reach Worldwide Express, is a Petaling Jaya courier delivering
same-day and next-day parcels in Malaysia; it now puts its weight on transport, relocation and freight. Its site
is mxpress2u.com. sure-reach.com now belongs to an unrelated records-management business.

## Numbers

An old Sure-Reach consignment-note guide prints the note number as two
digits, a hyphen and six digits, which its barcode gives as seven digits. Runs of digits that short are shared
by other carriers, so there is no rule. The tracker also takes shippers' references.

## Why there is no adapter

Its tracker posts the numbers to an open JSON endpoint without a login or CAPTCHA:
`POST goldv2.mxpress2u.net/goldv2webtracking/TrackShipment`, with the antiforgery token its page and cookie
carry. That host, which also serves the older tracker the site's footer links
(`gold.mxpress2u.net/gold/PublicShipmentTracking.aspx`), accepts no connection, from Malaysian networks either,
while mxpress2u.com answers. No reply can be read, so no public number has been looked up.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
