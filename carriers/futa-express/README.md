# FUTA Express

FUTA Express carries parcels on the Phương Trang (FUTA Bus Lines) coach network between Vietnam's provinces. It is on
Vietnam's list of licensed postal enterprises. Its site, futaexpress.vn, tracks bills in a box on its home page.

## How it works

1. `direct`: one `GET https://api.futaexpress.vn/bo-operation/f1/full-bill-by-code-public/{number}`, the back-office
   lookup the home page's tracking box asks without a login, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number FUTA Express does not hold answers a bill numbered 0 with every field empty, which the box words as not
  found: only that is not found. A reply with an error, or for another bill number, is inconclusive.
- The box draws each package with four steps and their times: taken in, on its way, arrived and delivered. The adapter
  makes a row of each step that has a time, puts the sending office on the first and the receiving office on the
  arrival, and stages the bill at the step its least advanced package has reached.
- The box shows a time's reading in UTC with no zone, as the office's clock. The adapter keeps that reading in
  `local_time` and states no instant.
- The adapter reads the parties' names, the weight of all packages together, and the size of a bill's only package.
  The box also shows the phones, the package contents and the charges, which are not read.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the box's script draws. The live check covers
  the route and its not-found answer.
- The box takes any code. A bill looked up by another of its codes answers under its own number and is left
  inconclusive.
- No delivery estimate. Delivery photos need an account.

## Numbers

FUTA Express bills are FX and 13 digits, as a public guide shows. No public page shows a bill its tracker still holds,
so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name. The adapter takes 5 to 40 letters and digits.

## Links

The home page's box looks numbers up in place, and the site's order pages need an account, so the catalog gives no
tracking link.

## Testing

Set `FUTA_EXPRESS_TRACKING_NUMBER` outside the repository for a found bill and run
`npm run test:carriers:live -- carriers/futa-express`. The not-found check asks an invented number, or
`FUTA_EXPRESS_UNKNOWN_NUMBER` when set.
