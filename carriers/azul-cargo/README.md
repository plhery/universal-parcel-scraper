# Azul Cargo Express

Reads Azul Cargo Express's public tracker on `azullogistica.com.br` through the optional TRAWL
browser service.

## Retrieval

Akamai refuses plain HTTP clients every page of the site, its home page included, so the
adapter has no direct step. The tracker's share link, `/Rastreio/Rastrear?awb=`, answers in
a browser like its form, which posts one `Awbs[]` entry and `BuscarRastreioPor: awb` to the
same path. The server renders one card per AWB. The card's id must be the whole requested AWB,
and an unknown AWB is named in the page's "Nenhum rastreio encontrado" notice. A page without
either is not a missing parcel.

The card keeps its full history in a hidden list, newest first, under the six phases of its
progress rail. Scans name their terminal ("Terminal de cargas") or airport ("Aeroporto") by town,
state and airport code, kept as the town and state; a row stored with the airport still in its
wording is the same scan. Some name a unit's code in capitals after the wording instead, which names no place: the
row keeps the tracker's wording and its stage comes from the wording before the code. Their clocks carry a day and a month without a year or a zone: the year is the latest
that puts the clock no later than the next day, and scans keep their wall clocks. The parcel's
stage is the card's last phase. The delivery scan names who took the parcel, kept as its
signatory; the phases' headings are not scans.

## Numbers

Azul tracks a shipment by its AWB: eight digits, or eleven. The form strips the airline's 577
prefix from an eleven-digit AWB, and so does the adapter. An eight-digit AWB ends in the first
seven digits modulo 7, as airline AWB serials do, and a rule offers Azul for such numbers with
low confidence. Other carriers print eight digits too, so recognition asks Azul only about
lookups from Brazil, and in the browser, since the tracker answers nothing else. Eleven digits
are shared by several carriers, so no rule claims them.

## Links

The share link carries the AWB as `awb`. The former tracker took it as `n` on `Rastreio.aspx`
with the AWB type.

## Limitations

Akamai can still refuse the browser; enabled universal providers remain the fallback. Order
numbers and the account's CPF/CNPJ search are not supported.

## Testing

Set `FLARESOLVERR_URL` and `AZUL_CARGO_TRACKING_NUMBER`, then run
`npm run test:carriers:live -- carriers/azul-cargo`. `AZUL_CARGO_UNKNOWN_NUMBER` also checks an
unknown AWB.
