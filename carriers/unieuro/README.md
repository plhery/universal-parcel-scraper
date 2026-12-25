# Unieuro

Unieuro, Italy's electronics retailer, follows its online orders on its own tracker by order
number, whichever courier delivers them. The adapter reads that page over plain HTTP.

## How it works

1. `direct`: `GET https://tracking.unieuro.it/?t=<number>`. The server draws the order's page: a
   tab per line of the order, each with its status label and a timeline of dated steps. A read
   that fails to reach the tracker, or hangs, is sent once more.

## Notes

- An order number is eight digits; each line is the order's digits and one more. An order number
  reads its first line, a line's number reads that line, and a line the order lacks gets the same
  notice as an unknown number.
- The steps carry Italy's wall clock with no zone, so they are kept as local times. A delivery can
  have its day alone.
- "Preso in carico dal corriere" is written in the same minute as the preparation, before
  "Ricevuto dal corriere": the courier has the booking, then the parcel.
- The tracker knows some orders without showing any line, for instance after a disputed
  delivery. That page has no not-found notice, so it is read as a listed order without history.
- No detection rule claims Unieuro's numbers: eight or nine digits without a prefix or check digit
  match many carriers' numbers.

## Limitations

- The page names neither the courier nor its tracking number, and gives no place for a step.
- An order with several lines reads only the one asked for, or the first.
- The product's name is not kept.

## Testing

`npm run test:carriers:live -- carriers/unieuro`
