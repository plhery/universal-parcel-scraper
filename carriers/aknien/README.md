# Aknien

Tracks orders of Aknien (尼恩国际物流, 尼恩供应链管理（上海）有限公司), a forwarder of sea and air lines from China to
the United States, Mexico and Southeast Asia. The logistics tracking page of www.aknien.cn posts its numbers to the
company's own `selectSysOrderTrajectoryTrackApiList` lookup on the same host.

## How it works

1. `direct`: one POST of `{"orderNoList":[number],"source":1}` to the lookup, as the page sends it, which answers
   JSON. A number it holds gets one entry in `data` with its rows, each with the order number, a time and a
   wording; a number it does not hold gets `code` 200 and an empty `data`, the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account. Recognition asks the same lookup.

## Notes

- The site and the lookup are served over plain HTTP only: the HTTPS port answers with another site's expired
  certificate and an HTTP 404.
- The lookup matches whole numbers only. The adapter still reads an entry only when it is the one entry answered
  and every row's order number, and the entry's own when it states one, is the whole number asked; any other
  answer is indeterminate.
- The rows carry free wordings and no status code, so the carrier holds no wording map; the shared wording rules
  stage the rows they recognise, and a row they do not leaves the shipment unstaged.
- Rows keep their wall clock: the lookup writes no zone, and the steps happen at both ends of the line.

## Limitations

- No place, delivery estimate, weight, service name or delivery partner.

## Numbers

No public page shows an Aknien number, so there is no rule and the corpus holds no sample. The found reply is a
synthetic one in the lookup's layout. Detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

The tracking page reads the number from `code` in its address and looks it up when it opens, so the portal link
fills in the number.

## Testing

Set `AKNIEN_TRACKING_NUMBER` (and `AKNIEN_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/aknien`.
