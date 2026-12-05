# Yes-speed

Tracks shipments of Yes-speed (元速航空, 广东横琴元速跨境物流有限公司), a forwarder of air and sea freight from China
to Mexico and other Latin American countries, with customs clearance and delivery to marketplace warehouses. The
出货跟踪 box on yes-speed.com opens the company's tracker at www.yes-speed.com:84/track, whose script asks a lookup
on the same host.

## How it works

1. `direct`: one GET of `/prod-api/tmsbusiness/trackEvent/oms/hawbcode/v2?codes=<number>`, as the tracker's script
   sends it, which answers JSON with one record per number asked. A record has its group (`groupCode`), its rail of
   nodes and its rows, each with a description, a place, a time and a node icon. A number the tracker does not hold
   gets a record in the `NOT_FOUNT` group, the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account. Recognition asks the same lookup.

## Notes

- The box takes a waybill or a customer order number. The adapter reads a record only when it is the one record
  whose `hawbCode` is the whole number asked; any other answer is indeterminate. The lookup repeats the number it
  was asked as `hawbCode`, a partial number too, and puts it in `NOT_FOUNT`, so it matches whole numbers.
- The group is the carrier's own summary and sets the status. `WARNING` is labelled 预警 (a warning) in Chinese
  and Pre-alert in English and Spanish, so it names no stage and the rows decide. Rows are staged by their node
  icon where the rail names a stage (transport, airport, customs, delivered), otherwise by the shared wording rules.
- Rows keep their wall clock: the page shows the time as written, without a zone, and the steps happen in China
  and at destination.
- The page heads a row with its description and shows the carrier's own note under it; the adapter keeps the
  description and uses the note only when the description is empty. The proof-of-delivery link and the origin
  country stay behind.
- A page in place of the JSON is a challenge, a non-200 answer a transport failure, and a reply the adapter cannot
  read a schema error; none of them is not-found.

## Limitations

- No delivery estimate, weight, service name or delivery partner.
- A customer order number is read only if the lookup repeats it as the record's `hawbCode`.

## Numbers

No public page shows a Yes-speed number, so there is no rule and the corpus holds no sample. The found reply is a
synthetic one in the layout the tracker's script reads. Detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name.

## Links

`https://www.yes-speed.com:84/track?trackNumber=<number>` opens the tracker on the number, as the home page's box
does.

## Testing

Set `YES_SPEED_TRACKING_NUMBER` (and `YES_SPEED_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/yes-speed`.
