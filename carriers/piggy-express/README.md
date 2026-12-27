# Piggy Express

Piggy Express (PiggyExp, 小猪物流) is a Los Angeles last-mile e-commerce carrier serving the United
States and Canada; PiggyShip is its earlier brand. Its site is piggyexp.com.

## How it works

1. `direct`: `GET https://piggyexp.com/track` for a guest session and its form token, then
   `POST https://piggyexp.com/track/query` with the token and the number, as the page's form sends them.
2. `retry`: both once more, with a new session, when the first fails to reach the tracker or hangs. The
   first gets half of the budget.

## Notes

- The page's form asks for the number alone. The two PiggyShip trackers still ask for the ZIP code
  beside it, so they are not used.
- The reply is HTML and does not repeat the number. Each lookup has a session of its own, so the reply
  is the one to its number.
- `No record found` is the tracker's answer for a number it does not know. A refused token (HTTP 419) and
  any other status say nothing of the parcel.
- Scans state no zone. They are the facilities' wall clocks, dated by their place. 17TRACK labels the same
  digits with China's offset, and its copy is read the same way.
- A place is written from the state down (`TX,SAMPLE CITY,00000`). It is given from the town up with its
  country, and without the ZIP code, which is the recipient's once the courier has the parcel.
- "The courier has received this parcel" comes days before the delivery: in transit, no acceptance.

## Limitations

- No recipient, estimate or weight is given. The delivery's photos are not read.
- The tracker forgets old parcels: the public sample is no longer known.

## Numbers

`PG`, two digits for the year, three for the day of the year, then eleven more. No other carrier prints
this shape: Passport's `PG` numbers end in a country code.

## Links

Tracker addresses on piggyexp.com and dsp-tracking.piggyship.com carry the number in their `tracking`
parameter, and piggyship.com's in the path, with a ZIP code after a plus sign at times. The page itself
reads no number from its address, so the catalog links the empty search page.

## Testing

Set `PIGGY_EXPRESS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/piggy-express`. The not-found check needs no input.
