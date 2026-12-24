# Express.Ru

Express.Ru («Экспресс Точка Ру»), a Moscow courier service founded in 2001, delivers documents and
parcels in cities across Russia through its own and franchised offices. Its site is express.ru.

## How it works

1. `direct`: the request the tracking box on every page of express.ru makes, a form `POST` of the number to
   `https://www.express.ru/office/tracking`, with no cookie, login or CAPTCHA. When the box lists nothing, a
   `GET https://www.express.ru/api/tracking` with the number and the key the tracking page gives every visitor.
2. `retry`: the same lookup once more when the first fails to reach the site or hangs. The first gets half of the
   budget.

## Notes

- The box lists each shipment under its number, with its rows and, nested under an order's row, its waybill's rows;
  the shipment must carry the number asked. It words an empty list as a delay or missing information, so the adapter
  asks the waybill service, which answers "Отправление с указанным номером не зарегистрировано" ("no shipment is
  registered under this number") for a number it does not hold: only that is not found.
- Rows give a date and time without a zone, kept as their wall clock (`local_time`).
- The two wordings in Express.Ru's API guide are staged as statuses.json records; other rows take the shared wording
  rules, which leave most Russian wordings without a stage.

## Limitations

- No place, delivery estimate or weight. Of the rows' notes only the courier who brings the parcel is read, and the
  point of departure, which the box shows, is not.
- The layout of a found reply comes from the box's script and the API guide: no public shipment has shown one yet.

## Numbers

The tracker and API guide give orders as Web- and ten digits and waybills as WEBN and seven to ten digits. Those
suggest Express.Ru at low confidence, since no public shipment shows them yet. The adapter writes an order with its
hyphen, as the site prints it. Customers can also give waybills their own numbers, which no rule can know.

## Links

The tracker has no per-shipment address, so there are no tracking links.

## Testing

Set `EXPRESS_RU_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/express-ru`. The not-found check asks an invented waybill, or
`EXPRESS_RU_UNKNOWN_NUMBER` when set.
