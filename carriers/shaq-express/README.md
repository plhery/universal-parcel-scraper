# ShaQ Express

ShaQ Express of Accra delivers parcels in all sixteen regions of Ghana, and delivers passports for
Ghana's Ministry of Foreign Affairs. It is on the Postal and Courier Services Regulatory
Commission's list of licensed courier operators.

## How it works

1. `direct`: `GET https://iam.shaqexpress.com/v2/en/tracking/<number>`, the lookup a package's page on
   `tracking.shaqexpress.com` makes. It needs no session or token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: the package in `data` with its number, a status, the shop, the customer, the
  sender's address, a delivery window and its steps, each a name, a description and a date. Steps not reached yet have no date. The
  number must be the one asked.
- A number the tracker holds nothing for gets HTTP 400 with "Package not found". Only that answer is not found.
  Another 400 or 404 message, such as a missing route's, is a tracker out of service, as are a redirect and
  another error status; HTTP 403 or a verification page is a challenge, and a reply that is not the expected
  JSON is a schema failure.

## Numbers

No public page shows a whole number or its layout, so there is no rule.

## Notes

- Dated steps become events under their name, which the shared wording rules stage; descriptions, which can name
  the rider, are left out. The package's status sets its stage when the rules read it.
- A date with an offset is an instant; one without is kept as a wall clock in `local_time`.
- `partner` is the sender, `customerName` the recipient, and `eta` the first and last day of the delivery.
  The sender's address and the order reference are dropped.
- No public number is known, so the package reply is checked against a synthetic reply in the shape the page's
  script reads, and its date format is not confirmed.

## Links

`tracking.shaqexpress.com/packages/<number>` opens one package.

## Testing

Set `SHAQ_EXPRESS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/shaq-express`. The not-found check asks for an invented number unless
`SHAQ_EXPRESS_UNKNOWN_NUMBER` names another.
