# AAF

Tracks orders of AAF (深圳市美通供应链有限公司), a Shenzhen forwarder of air, sea and rail lines to Europe and the
United States since 2008. The order tracking box in the header of www.szaaf.com asks the company's own
`v1/track/aafOrderTrack/getTrackInfo` lookup on the same host.

## How it works

1. `direct`: one GET of the lookup with the number in `orderNo` and `custVisible=1`, as the box asks it, which
   answers JSON. A number it holds gets `code` 200 and its rows in `data`, each with the order number, a wording,
   a time and a place; a number it does not hold gets `code` 500 and 系统无此订单号对应的订单信息 ("the system has
   no order under this number"), the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account; the bearer token of AAF's API documentation is for its other
routes. Recognition asks the same lookup.

## Notes

- The lookup matches whole numbers only. It also takes a customer's own order reference and then answers with
  the system order's rows, under the system number: the adapter reads rows only when their `orderNo` is the whole
  number asked, and treats any other answer as indeterminate.
- No AAF order has been kept as a sample: the system numbers of AAF's published API examples are no longer held.
  The found reply is read in the layout of that documentation, whose track example gives the wordings the status
  map holds. They are templates with the step's clocks filled in, so the map matches a wording with any clock;
  the shared wording rules stage other rows.
- A row of type 2 (`eventTimeType`) is a step the tracker expects, not one that happened, and is left out. The
  tracker writes 国内地点 ("a place in China") as the place of the steps in China, which names none.
- Rows keep their wall clock: the lookup writes no zone, and a customs release abroad states its local time.
- The site's box shows each row's time and wording; the place is in the lookup's reply only.

## Limitations

- No delivery estimate, weight, service name or delivery partner.

## Numbers

AAF's published examples write system order numbers as AAGM and ten digits, but no public page shows an order the
tracker still holds, so there is no rule and the corpus holds no sample. Detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking box opens over any page of the site and reads no number from its address, so the portal link opens
the home page.

## Testing

Set `AAF_TRACKING_NUMBER` (and `AAF_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/aaf`.
