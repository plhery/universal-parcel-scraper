# ColliCare fixtures

Replies of the tracking page's `public-search` call.

- `found.json`: synthetic, in the layout of the search's reply: a shipment of two packages, one delivered and one
  still at the terminal, with names, addresses, references and a proof of delivery the parser leaves out. Steps
  of code `unknown` carry the tracker's Norwegian wording, as it leaves them untranslated.
- `not-found.json`: the reply for `70000000000000001`, an invented number.
