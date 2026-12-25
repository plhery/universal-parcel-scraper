# Sol Express

Sol Express (赛洛快运), a freight forwarder registered in Hong Kong, sends air, sea and express
shipments from China to Israel, duty paid or not, and keeps a warehouse in Israel, where couriers
such as e-Cargo deliver the last leg. Its site is solexpress.cn and its tracker, SOLTRACK, is at
sol-track.com.

## How it works

The adapter reads the number's own page on sol-track.com, with no session, and takes the
statuses listed under its tracking information. It checks that the page names the whole number.

## Notes

- Statuses carry a wall clock and no zone, so they keep it as local time.
- The tracker gives every parcel a first status when it creates it, so its "No statuses" answer
  for a number is read as not found.
- The page's password form, which shows the recipient more, is not used.
- The estimated delivery is a range of days without a year. It takes the year nearest the newest status
  and is given until the parcel is delivered, waits for pickup, turns back or moves past it.

## Limitations

The page shows no locations.

## Numbers

Its shipping policy says every shipment gets a number made of ECSE and eight digits. The only
public number is the first example in the tracker's bulk-tracking box, and e-Cargo, its Israeli
last-mile partner, also gives numbers starting with EC, so no rule claims the layout.

## Links

Tracking links carry the number as the path on sol-track.com.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/sol-express
```

`SOL_EXPRESS_TRACKING_NUMBER` overrides the sample; `SOL_EXPRESS_UNKNOWN_NUMBER` overrides the
invented number.
