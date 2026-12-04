# Nord Wheel fixtures

Replies of `nordw.ru/ajax/track-consignment/`, the call Nord Wheel's tracking page makes. The popup markup under
`message` is the site's own, the same for every waybill; the parser does not read it.

- `found.json`: the tracker's reply for a waybill from Nord Wheel's public API specification (see `numbers.json`).
- `not-found.json`: the tracker's reply for `НФ-00000001`, an invented waybill.
