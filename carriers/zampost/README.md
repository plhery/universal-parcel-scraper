# Zampost

Zampost parcels use enabled universal providers. There is no dedicated adapter.

Zambia Postal Services Corporation is Zambia's national postal operator, and the public postal
operator on ZICTA's [list of licensed postal and courier
operators](https://www.zicta.zm/media/publications).

## Numbers

Zampost's registered items, parcels and EMS items carry UPU S10 numbers ending in `ZM`. Generic
postal detection handles these numbers, so no rule for Zampost claims them. No public page shows a
whole Zampost number.

## Retrieval lead

Zampost's home page links the Post Global tracker at
`postglobalonline.com/postglobal/zambia/vpo/Track.aspx`, which answers over plain HTTP. As on
Botswana Post's and Posta Kenya's Post Global trackers, the ASP.NET page looks an item up through a
postback of its item field, here an Ajax partial postback, and offers a proof-of-delivery download.
The [Posta Kenya adapter](../posta-kenya/README.md) reads the same platform. No public number has
been seen, so there is no adapter.

## Links

The tracker answers a posted form, so no address is known to open one item.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
