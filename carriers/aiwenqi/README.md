# Aiwenqi Logistics

Aiwenqi (爱文琪, 上海爱文琪货运代理有限公司) is a Shanghai freight forwarder. Its tracker is track.51kdlm.com.

## How it works

1. `direct`: one `POST https://erp.51kdlm.com/open/trace.html` with the form field `track={number}`, as the tracking
   page asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply gives one entry per number, naming it. Only an entry's 无此单号 ("no such number") is not found; another
  refusal, or a reply code other than 0, is not.
- Scans keep their text and wall clock, newest first; the system writes no zone. They are staged by the shared
  wording rules, and the entry's own status stands in when the scans stage nothing.
- The page heads the scans with the line's name, the status and the route (`from >>> to`). The country the route
  ends in is the destination. The line's name, which may be a service or a courier, and where the route starts are
  not kept.

## Limitations

- No Aiwenqi parcel has been seen found under a public number: the found reply is read as the tracking page reads
  it. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows an Aiwenqi number, so there is no rule and detection never offers the carrier. The adapter takes
5 to 40 letters, digits and hyphens.

## Links

The tracking page reads no number from its address, so the catalog links to the page itself.

## Testing

Set `AIWENQI_TRACKING_NUMBER` (and `AIWENQI_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/aiwenqi`.
