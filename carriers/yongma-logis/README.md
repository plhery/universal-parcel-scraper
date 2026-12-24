# Yongma Logis

Yongma Logis (용마로지스) is the Dong-A Socio Group's logistics company, based in Gimpo. It runs
pharmaceutical and consumer-goods logistics with its own delivery centres and delivers parcels between
businesses.

## How it works

1. `direct`: one `POST https://ylis.yongmalogis.co.kr/task/cmm/modalDeliveryCargoTrace/selectDeliveryCargoTrace.do`
   with the JSON `{"ord_dt":"","owr_cd":"","ord_no":"","owr_ord_no":"{number}","call_type":""}`, as the tracking
   window sends it once it has loaded, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers four lists: the rows, the order, its goods and its failed deliveries. With all four empty the
  window says it found nothing for the number: only that is not found. Any status but 200 is the route failing.
- The window lights one of five steps by the order's status code: taken over, hub, delivery centre, out for delivery
  and delivered. It lights the last step for a cancellation too and opens the cancellation's details, so the adapter
  reads those codes as a return. The parcel's stage comes from the code, and from the rows when the window does not
  sort the code. A row worded as a step takes its stage; other rows take the shared wording rules, which stage no
  Korean wording. An order without rows stands on its code alone.
- Rows give a date, a centre and a status; failed deliveries a reason and a time, and they read as failed attempts.
  Times have no zone: each keeps its wall clock in `local_time`, and a date alone is that day at midnight.
- The window shows the order's waybill: an answer naming another number is inconclusive. The sender's name, the
  recipient and their address are read, and the driver with their phone once the parcel is out for delivery. The
  sender's address, quantities, vehicle, goods and the centres' phones are not.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the window's script draws, and the format of a
  row's date is not known. The live check covers the route and its not-found answer.
- Rows of one day are ordered by the direction the list runs in, oldest first unless the list shows otherwise.
- No delivery estimate or weight.

## Numbers

The home page's waybill box sends whatever is typed. No public page shows a Yongma Logis number, so there is no rule
and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier
name. The adapter takes 6 to 30 letters, digits and hyphens.

## Links

The home page's waybill box opens `ylis.yongmalogis.co.kr/cmm/modalDeliveryCargoTrace.do?ordno=<number>`, which
writes the number into the window and asks the service on load; the catalog reads the number from `ordno`.

## Testing

Set `YONGMA_LOGIS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/yongma-logis`. The not-found check asks an invented number, or
`YONGMA_LOGIS_UNKNOWN_NUMBER` when set.
