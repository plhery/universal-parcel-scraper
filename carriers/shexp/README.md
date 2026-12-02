# Shenghe Logistics

Shenghe Logistics (盛和物流, SHEXP) is a Shenzhen forwarder that runs express parcel lines to the United States,
Canada and Europe and FBA freight. Its site is singhotexp.com.

## How it works

1. `direct`: one `POST http://www.singhotexp.com/query/trackinfo.htm` with `n={number}`, as the site's tracking page
   asks it for each number it lists, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The site serves plain HTTP only.
- The reply is an HTML fragment for the page's results table. A number the firm does not hold leaves its table empty,
  or the reply blank: only that is not found. The fragment does not name the number, so the request alone binds it.
- Rows are read as the page reads them: newest first, each with its time cell, a wall clock or a day, and its
  description, which the page searches for English words such as "Delivered".

## Limitations

- No SHEXP parcel has been seen found under a public number: the found fragment is read as the tracking page reads
  it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No separate place, delivery estimate or weight.

## Numbers

No public page shows an SHEXP number, so there is no rule and detection never offers the carrier: parcels reach it by
an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page takes numbers only from a posted form, so the catalog gives no tracking link.

## Testing

Set `SHEXP_TRACKING_NUMBER` (and `SHEXP_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/shexp`.
