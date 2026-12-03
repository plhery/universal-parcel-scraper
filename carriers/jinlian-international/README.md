# Jinlian International Logistics

Jinlian International Logistics (锦联国际物流有限公司, JLFBA) is a Yiwu forwarder with a South China centre in
Shenzhen. It ships sea, air and rail freight to Amazon and overseas warehouses. Its site's tracking page,
jlfba.com/track, follows its waybills.

## How it works

1. `direct`: `POST https://www.jlfba.com/api/tracking` with `{"serviceOrderNumbers": [number]}`, the request the
   tracking page makes, with no key, cookie or CAPTCHA.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- `{"code":0,"data":[]}` is the answer for a number the firm holds nothing under. Any other `code` is an unfinished
  lookup.
- Only the row whose waybill number or customer order number is the number asked is read.
- The waybill's status code, or its short form, gives the current stage. Each row's milestone code gives its stage.
  Both code lists and their labels come from the tracking page's bundle, and the shared wording rules read the rest.
- Row times are read newest first. A time without an offset is kept as a wall clock, because the page does not say
  whose clock it is.
- Container and vessel names and the customer's order number are not kept.

## Limitations

- No Jinlian waybill has been seen found under a public number. The found reply is read as the tracking page reads
  it. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a Jinlian waybill number, so there is no rule and detection never offers the carrier. Parcels
reach it by an explicit carrier, a tracking link or a universal provider's carrier name. The adapter takes 4 to 40
letters, digits and hyphens.

## Links

`jlfba.com/track?orderNum=…` and its `www` form name the number. The page looks it up on load.

## Testing

Set `JINLIAN_INTERNATIONAL_TRACKING_NUMBER` (and `JINLIAN_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/jinlian-international`.
