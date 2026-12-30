# Shippit

Shippit is an Australian delivery platform: shops in Australia, New Zealand and Singapore book their
parcels with a choice of couriers through it, and their buyers follow them on Shippit's page under
Shippit's own number. Tracked through that page.

## How it works

1. `direct`: `GET https://app.shippit.com/tracking/{number}`. The server writes the order, the shop,
   the courier and each parcel's reports into the page (`__NEXT_DATA__`). No account, key, session or
   browser is needed, and either case of the number opens it.
2. `retry`: when Shippit cannot be reached or hangs, the page is asked again once. The first try gets
   half of the budget.

- A number Shippit does not hold gets HTTP 404 with its "Package not available" page. Any other 404
  or a redirect is a moved route. The page shows the same words when it cannot load an order it
  answers for, which is inconclusive.
- The order's own number must be the whole number asked.
- The JSON service behind the form on shippit.com gives the same steps without their offsets, the
  courier's words or its number, so it is not used.
- Recognition reads the same page.

## Notes

- Shippit files every report under one of its statuses and keeps the courier's words beside it. The
  status gives the stage, but for a few words that say the courier took the parcel over, and
  Australia Post's "Returned to Sender - …", which is written when the item turns back, not when the
  shop has it. A round after that is the shop's.
- The description is the courier's words, or the page's label for the status where they are missing,
  a card's number or a box measured again. A status said twice and the place the report names already, as
  AMS eGroup writes them ("In Transit - In Transit - …"), are said once.
- Every time comes with the shop's offset. AMS eGroup's scans have the clock of their place under it, so
  those in New Zealand and at its Sydney warehouse are dated by the place; no other courier's scans have
  shown such a mistake.
- An order can hold several parcels. Reports they share are kept once, and the order stands where its
  least advanced parcel does. The order's own state is not read: it can stay on "awaiting collection"
  after the parcels went back.
- The estimate is the one the page shows while the parcel is on its way: Shippit's forecast, else the
  last day the service allows. A day the reports have passed is dropped.
- `delivery_carrier` and `delivery_tracking_number` are the courier and its own number, for couriers
  whose tracker takes the number the page gives. NZ Post's takes the parcel's whole barcode. Uber's
  is no tracking number.
- A customer's return keeps the page's words for it, and names neither a sender nor an address.

## Numbers

A number is `PP` and eleven random letters or digits, as Shippit's help page describes and archived
tracking links show; some hold no digit. `shippit-1` leaves out nine digits in a row after `PP`, which
is a postal item number or a counter.

## Limitations

- A proof of delivery opens with the recipient's e-mail address and is not read.
- The hours of an express or on-demand order and a booked delivery slot are named in
  `unread_estimates`.

## Links

`app.shippit.com/tracking/{number}`, or `/track/{number}` in older notices, opens the order;
`-1` behind the number chooses one of its parcels.

## Testing

`npm run test:carriers:live -- carriers/shippit`, with `SHIPPIT_TRACKING_NUMBER` and optionally
`SHIPPIT_UNKNOWN_NUMBER` set outside the repository.
