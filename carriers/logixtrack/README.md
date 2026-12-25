# LogixTrack

LogixTrack's tracker at logixtrack123.com follows parcels from China abroad, under numbers of LT and sixteen
digits. 17TRACK names it as LogixTrack. The adapter reads the tracker's lookup.

## How it works

1. `direct`: `GET https://www.logixtrack123.com/tracking?info=<number>` with the page as referrer, as the page's script
   asks it. It answers code 1 with the parcel and its rows, or code 0 with "No logistics information found" for a
   number it does not hold. A network failure is tried once more (`retry`).

## Notes

- The lookup answers an empty page to a request without the page's referrer; an empty answer is inconclusive, never
  not found.
- Rows come newest first as text sorts their times, which puts a wall clock below the instants of its day. The
  adapter sorts them again, reading the service's own rows, placed in China, on China's clock, as a consumer dates them.
- A row's time is labelled UTC, or is the wall clock of the service's own rows, which stays a wall clock.
- The service turns every labelled row to UTC from China's clock, those written abroad too: read as they come, a flight
  from China to Germany would last four hours and DHL would deliver before dawn. For DHL's rows, and every row from the
  landing on, the adapter takes the wall clock back and reads it on the destination's clock. Where the destination has
  several, the row keeps the wall clock alone.
- The service's own rows name China as CN. Other rows name a site by two letters, such as SZ for Shenzhen, which reads
  as another country's code, so they are kept without a place.
- The destination comes from the parcel's country in Chinese.
- The detection rule is low: LT and sixteen digits is a shape of this tracker's numbers, not a published format.

## Limitations

- The tracker shows no status of its own: the parcel's stage comes from its rows' wording.
- The sender's number, service code and origin country are not read.

## Testing

`npm run test:carriers:live -- carriers/logixtrack` (set `LOGIXTRACK_TRACKING_NUMBER` to read a parcel)
