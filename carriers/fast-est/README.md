# Fast.Est

Fast.Est orders are tracked on Transitpoint, a delivery-management service.

Fast.Est, from Padua, delivers large appliances to the floor with two people, installs them and takes old ones away;
Haier Italia names it as its courier.

## Numbers

The tracker takes the order's reference. Fast.Est's own references are FAST and digits; references of the
retailers it delivers for have no published layout. No rule offers Fast.Est.

## How it works

`GET transitpoint.us/tracking/<account>/<reference>` renders the order on the server, without a session or
CAPTCHA. Transitpoint files each order under an account, and a reference is found only under its own. The adapter
knows two:

- 137, which holds Fast.Est's own FAST references;
- 67, in Unieuro's colours, which Fast.Est's site's tracking form opens.

A FAST reference is asked under 137 first, any other under 67 first, and the other account after a not-found
answer. The adapter reads the order whose reference matches the one asked, and its steps: the status, the
sentence about it and the date and time. A lookup that fails to reach the tracker or hangs gets one more try.

- "Non ho trovato nessuna informazione!" under both accounts is not found.
- An order without steps has no history yet.
- A page whose orders all carry another reference is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer an unavailable tracker.

## Notes

- Statuses carry no codes. [statuses.json](statuses.json) stages the ones seen, and the shared wording rules the
  others. An appointment keeps the stage before it, since a pickup and a delivery can both have one; its day and
  hours stay in the step's description.
- A step's sentence usually repeats its status and says more, so it becomes the description; a sentence that does
  not repeat the status follows it.
- The page states no zone, so a step keeps its wall clock.
- The page also shows the goods, the quantity, who acted on each step, a map and the zone hub's contacts. The
  adapter reads none of them: who acted is the customer or the hub's firm, never a named courier.
- Transitpoint answers any account number with Fast.Est's page; the adapter asks only the two known to hold
  Fast.Est orders.

## Links

`transitpoint.us/tracking/67/<number>` opens one order under the account Fast.Est's site's form opens, and the link
rule matches only that path. An order under 137 opens at `/tracking/137/<number>`, which no rule matches.

## Testing

Set `FAST_EST_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/fast-est`. The not-found check asks an invented reference under both
accounts, or `FAST_EST_UNKNOWN_NUMBER` when set.
