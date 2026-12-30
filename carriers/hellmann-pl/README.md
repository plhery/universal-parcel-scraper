# Hellmann Poland

Hellmann Worldwide Logistics Polska carries road groupage in Poland and abroad. Its road shipments have their own
numbers and tracker; the Hellmann entry asks only the group's worldwide tracker.

## How it works

1. `direct`: one `GET https://info.hwl.pl/tt/?searchKey={number}`, the search the tracker's form makes, followed to the
   order's page. The `CacheLang=EN` cookie asks for the English page. No key, CAPTCHA or browser is needed.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The page must name the number asked as its own order number. The customer's order number, beside it, does not count:
  two customers can use the same one.
- For a number it doesn't know, the tracker shows its empty search page without a message. That does not prove the
  order is missing, so it is `indeterminate` (`portal_not_found`).
- Events have a wall clock without a zone, read as Poland's. The branch is the place.
- Only the names of a booked order, of the car sent to collect it and of the goods taken in at a branch or loaded there
  for the next are mapped. Any other name keeps the carrier's words and gets its stage from the shared wording rules, or
  none.
- The tracker can add the goods' arrival at a branch later, on a clock before the car's. The car then says nothing of
  where the goods are, and the shipment stays on its way.

## Limitations

- The tracker finds a customer's order number only with the delivery postcode. The adapter asks for no postcode, so it
  takes the carrier's own order number.

## Numbers

Order numbers have ten digits, as many other carriers' do, so there is no rule and no recognition: the adapter runs
when Hellmann Poland is selected. No public page shows one of its numbers.

## Links

`info.hwl.pl/tt/?searchKey=<number>` opens one shipment.

## Testing

`HELLMANN_PL_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/hellmann-pl`
