# Andesmar Cargas

Andesmar Cargas parcels use enabled universal providers. There is no dedicated adapter.

Andesmar Cargas is the parcel and freight arm of the Andesmar bus group from Mendoza, with more than
300 branches across Argentina.

## Numbers

Its receipts print a fifteen-digit tracking number beside the guide number, a branch code and a
letter. The corpus holds a guide number from Andesmar's API documentation, which the tracker's
guide search finds. One guide cannot show the shape is Andesmar's alone, and fifteen digits are a
shape many carriers share, so there is no rule.

## Why there is no adapter

Its tracking page posts the number to
`/PaginaAE/WebServices/SeguimientoOnline.asmx/SeguimientoOnline` without a login or CAPTCHA. One
public guide is known. An adapter can follow.

## Links

`/seguimiento?numero=<number>&tipo=seguimiento` looks a tracking number up, and the library reads
the number from that address. Addresses with another `tipo` hold a guide, remito or order number,
which the library leaves alone.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
