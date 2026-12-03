# CARRY FLAP

CARRY FLAP parcels are tracked on its own tracker.

CARRY FLAP (キャリーフラップ株式会社), based in Nagoya, delivers shippers' parcels of up to 20 kg to
businesses in Aichi, Mie, Gifu, Nagano, Shiga and Shizuoka in mixed loads, with contracted
drivers and its own delivery system, CarrySEARCH. Its site is carry-flap.com.

## Numbers

Its tracker asks for an inquiry number (問い合わせ番号) in half-width digits. No public page shows
one or states its layout, so there is no rule. The adapter takes 6 to 20 digits.

## How it works

1. `direct`: asks `api.carry-flap.com/v3/historyStatusInfo/getDataList` with the number as
   `invoiceNumbers`, as the tracker at `tracking.carry-flap.com` does, without a session, key or
   CAPTCHA. The page sends several numbers at once, comma-separated; the adapter sends one.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

The reply has a row per number with its statuses. A row without statuses is the page's
送り状番号未登録 ("invoice number not registered"): not found. A failed lookup or a reply without
the number's row is inconclusive; HTTP 429 is a rate limit, another HTTP answer an unavailable
tracker.

## Notes

- Statuses come as codes. The page shows only those of its customer status list, by that list's
  label, and drops a status repeating the one before it unless the parcel was taken back (持戻り);
  the adapter reads them the same way. `statuses.json` holds that list.
- 削除漏れデータ, shipment data that should have been deleted, says nothing about the parcel and
  keeps the stage before it.
- Times come without an offset and keep their wall clock; each status names its office.
- The tracker keeps 90 days of statuses.
- No public number is known, so the found reply is synthetic, in the layout the tracker's script
  reads.

## Links

Tracking links carry the number as `invoiceNo` in the tracker's address after `#/home`; the page
looks it up when it opens.

## Testing

Set `CARRY_FLAP_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/carry-flap`. The not-found check asks an invented number, or
`CARRY_FLAP_UNKNOWN_NUMBER` when set.
