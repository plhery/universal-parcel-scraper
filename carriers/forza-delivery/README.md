# Forza Delivery Express

Forza Delivery Express is a courier in Guatemala, Honduras and El Salvador that delivers online
shops' orders, often collecting cash on delivery, through its own facilities and couriers.
Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://rastreo.forzadelivery.com/fd2/Home.aspx/API`, the page method the
   tracking page posts its lookups to, with the body
   `{"path":"Tracking/GetNewDeliveryTracking","data":"…"}`. `data` is a string of JSON with the
   method's name and its parameters: the `FD` series as `GuideSerie`, the digits as
   `GuideNumber`, and an empty reference and phone. It needs no cookie, token, key or browser.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget.
3. `browser`: after a challenge, an optional private Playwright browser at
   `FORZA_DELIVERY_BROWSER_WS_ENDPOINT` opens the official page and posts the same guest
   request from that browser's network. Its bounded reply goes through the same identity and
   history parser. Configure a browser on a network Forza accepts; another browser on the
   refused network does not establish access. The original challenge remains in telemetry.

- The reply nests three strings of JSON: ASP.NET's `d`, the relay's `Data`, and its `PayLoad`,
  the method's answer. The answer's `ObjectValue.IdResult` is 202 with the order and its
  milestones, newest first, or 404 for a guía the tracker does not know, which the page reports
  as missing and is the only missing guía.
- A relay that fails to reach the tracking service answers HTTP 200 without `Data` and names
  the status it got, such as `Conflict`. That is inconclusive, and `TooManyRequests` is a rate
  limit. Results the page shows its message for, such as 400 for a reference that names several
  guías, are inconclusive. ASP.NET's own failure is HTTP 500. A redirect, a 404 or a block page
  is no answer.
- The order must be the guía asked. The tracker reads the digits as a number, so leading zeros
  name the same guía.
- HTTP recognition makes only the direct request and network retry, even when browser recovery
  is configured. An order without milestones is a known guía.

## Notes

- The page asks for a reCAPTCHA checkbox before it enables its search button, but the lookup
  does not send its token and the tracker does not check one.
- Each milestone's `date` ends in `Z`, but the page shows its digits as they are, through the
  UTC clock, and the tracker's summary method gives the same digits without a zone. They are
  wall clocks to the second. The countries share UTC−06:00, but a milestone names no office or
  country, so the clocks stay `local_time`.
- A milestone's `stageId` stages it through [status.ts](status.ts), an incident on the round (45)
  and a validated one (50) by the reason their title gives after a dash or a colon; an id or
  reason the map does not know goes to the shared wording rules. A parcel is first in Forza's
  hands with its collection (2), a count of the stock (10), a receipt at one of its counters, the
  Express Centers (21), or a sender's drop box (51), whichever comes first; a later one is
  movement, but for a drop box's after a move, which says nothing. The cash on delivery paid out
  (25) moves nothing. Its description is the page's title, then its description when that says
  more than the title again. Incidents (45) put their classification first, as the page does.
- Descriptions stay as Forza writes them. A clause naming who took the parcel gives
  `signed_by`, and the scan is staged without it; the identity number a counter writes after the
  name is dropped. The recipient's name and address come from the
  order's `destiny`. The order's `customer` is `sender_name`: Forza's client, whose own order
  number the tracker takes too. The place it was collected at, who handed it in at a counter, the
  order's phone, the prices, the courier's user, the map points and the proof of delivery are not
  kept.
- The page also calls `GetTrackingPublic` for a summary with the destination town and an
  estimate. It answers older guías with a relay failure, and the adapter does not ask it.

## Limitations

- Older guías keep their order without milestones, which is no history.
- No delivery estimate, location, weight, service name or delivery instant.
- Forza's load balancer refuses requests from some networks, such as a data centre in Germany,
  with a bare 403 page, which is a challenge. Browser recovery is opt-in; enabled universal
  providers remain available when it is absent or fails, and can complete the local-clock history.
- Only guías. The tracker reads bare digits as a reference, which can name several guías, so the
  adapter puts `FD` before eight bare digits and refuses other bare digits.

## Numbers

Forza guías are `FD` and digits; the tracking page's own check takes six to nine digits, and
customers quote six to eight, often with a space or a dash after `FD`. `forza-delivery-1` claims
`FD` and six to eight digits with low confidence, because GLS, Loggi and TNT Italy numbers
overlap the shape. Recognition asks the tracker. [`numbers.json`](numbers.json) has a synthetic
guía of each length the rule takes.

Some parcels carry their guía with a `1` after its eight digits, as `FD` and nine digits. The
tracker doesn't know that number, so the lookup and the link leave the `1` out
([number.ts](number.ts)). Nine digits that end otherwise are asked as they are, and no rule
claims them.

Readers also give a guía's eight digits without `FD`, as the tracker's own address takes them.
`forza-delivery-2` suggests Forza for eight digits in the range its guías have reached, starting
with `4` or `5`, and recognition asks it only about a lookup from a country Forza serves.

## Links

The tracker's home page has a field to enter a guía.

The tracker opens one guía at `rastreo.forzadelivery.com/` followed by the guía, an address
Forza's own site builds. The tracker drops `FD` from the address and adds it back, so the
address works with or without the prefix. It shows the guía only after the reCAPTCHA.

## Testing

`npm run test:carriers:live -- carriers/forza-delivery`, with `FORZA_DELIVERY_TRACKING_NUMBER`
and optionally `FORZA_DELIVERY_UNKNOWN_NUMBER` set outside the repository. Set
`FORZA_DELIVERY_BROWSER_WS_ENDPOINT` outside the repository to exercise private browser recovery.
