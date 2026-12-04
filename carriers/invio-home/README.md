# Invio Home

Invio Home shipments use enabled universal providers. There is no dedicated adapter.

Invio Home, from Mantua, delivers and assembles furniture and décor at home for online shops and makers, with one or
two people per delivery.

## Numbers

The tracker takes the shop's order number or Invio's delivery note number. No public page shows one, so there is no
rule.

## Why there is no adapter

Each lookup needs the shop, picked from the tracker's list, and the number. The page's image CAPTCHA is drawn and
checked in the browser only: the page then asks the `trkusr` GraphQL query at `/gql/` with the shop and the number,
which answers `@eo@` for a number it does not hold, or a token that opens the shipment's history at
`/ordini/ord/trk/<token>/`, a page the server renders. With no public number, that page's layout and the tracker's
answers cannot be checked, so there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
