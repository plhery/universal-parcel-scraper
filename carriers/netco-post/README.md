# NETCO POST

Tracks NETCO POST waybills through the server action its tracking page calls.

NETCO POST is an express courier from Hanoi serving all of Vietnam. It is on Vietnam's list of licensed postal enterprises.

## How it works

1. `direct`: one `POST https://netco.com.vn/vi/tracking` with the header `Next-Action: {id}` and the
   body `[{"Code":"{number}","FinishMonth":3}]`, as the page calls its `trackLading` action. It
   needs no account, cookie, token or browser.
2. `action`: when the tracker no longer has the id, Next answers 404 with
   `x-nextjs-action-not-found`, or with a page. The adapter then reads the tracking page and its
   chunks, the last one first and eight at most, takes the id bound to `trackLading`, and asks once
   more with it. A page that binds no new id is a changed lookup, a schema error, never a missing
   waybill. A read id is tried first for six hours after it last answered.
3. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more within the
   budget. The first try, and the `action` step, get half of what is left.

- The reply is a React Server Components stream whose row 0 names the row holding the action's
  `{ success, data }` result. An empty `data` is not found; `success` false, an error row or a
  result without the waybill is inconclusive, and a Next redirect there is a moved route. A 403 or
  a firewall page is a challenge, a 429 a rate limit, and a redirect, a 404, a 405 or a 410 a moved
  route.
- The waybill must name the whole requested code. Recognition makes the same request.

## Notes

- A scan is one of `DataDetail`: its note for the customer, else its internal note, at `DateTime`.
  A clock without an offset keeps its wall clock.
- Statuses and notes are free Vietnamese text without codes. The page colours a status by its
  words; the adapter stages them by those words more finely, and a pickup that succeeded stays a
  pickup. The waybill's status is the headline. It sets the stage when it settles the waybill
  (delivered, returned or cancelled) or when no scan has a stage.
- `DealineTime` is the expected day, given while the waybill is not delivered.
- The actual recipient's name and address are read, and the weight when its unit is the kilogram.
  The number of pieces has no result field.

## Limitations

- No public waybill has shown a found reply: the parser follows the tracking page's script, and its
  found fixture is synthetic.
- `FinishMonth` 3 is the page's window: a waybill finished more than three months ago is not found.
- The scans have no place.

## Numbers

No public page shows one of its numbers; the form's placeholder is an example, so there is no rule.
The adapter takes 6 to 30 letters and digits with a digit.

## Links

`netco.com.vn/vi/tracking?code=<number>` opens one waybill. The page also reads `type`, which defaults to a
waybill.

## Testing

Set `NETCO_POST_TRACKING_NUMBER` (and `NETCO_POST_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/netco-post`.
