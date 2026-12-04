# Nova Kargo

Nova Kargo parcels use enabled universal providers. There is no dedicated adapter.

Nova Kargo is a domestic cargo company in Istanbul, with city courier, intercity and international
shipping. Its site is novakargo.com.

## Numbers

Public examples are twelve digits. Twelve bare digits fit many carriers' numbers, so there is no
rule.

## Why there is no adapter

Its tracker runs on Ajan.Net's Web Postman, in the older page layout of Ful Kargo's tracker and of
[Kargoist's](../kargoist/README.md) archived lookups, not [KargoTurk's](../kargoturk/README.md). It
answers an unknown number with "Kargo takip kodu bulunamadı.." and a barcode older than 90 days
with "90 günden önceki barkodlar sorgulanamaz", which both public examples get. The server draws a
found parcel without a script that shows its layout, and no found Nova Kargo page has been seen, so
neither its layout nor whether it first asks for a code sent by SMS, as Kargoist's tracker does, is
known.

## Links

`webpostman.novakargo.com/tracking?har_kod=<number>` opens one parcel. Nova Kargo's own site has no
tracking form, so there is no search page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
