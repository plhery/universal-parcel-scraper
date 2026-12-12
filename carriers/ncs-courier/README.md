# NCS Kurir

NCS Kurir (PT Nusantara Card Semesta), in Jakarta, delivers across Indonesia. Much of its work is
the payment and debit cards banks send their customers. Its site is ncskurir.com.

## How it works

1. `direct`: one `POST https://ncskurir.com/ncskurir/cardTrackingAPI` with JSON `{"Awb": number}`,
   the service its [card tracking page](https://ncskurir.com/ncskurir/cardTrack) asks. It needs no
   cookie, token or browser. When the card tracker does not hold the waybill, one
   `GET https://ncskurir.com/ncskurir/home/ajaxTracking?awb={number}`, the service of its
   [general tracking page](https://ncskurir.com/ncskurir/track).
2. `retry`: the read once more when it fails to reach a tracker or hangs. The first try gets half
   of the budget.

- The card tracker answers a waybill it holds with its rows and one it does not hold with code
  400. Each row must carry the whole waybill asked.
- The waybill is not found only when the general tracker does not hold it either (code 450). Its
  code 451 refuses a number it takes for a business waybill by its shape alone, an invented run of
  zeros included, so it is inconclusive. So is a waybill the general tracker holds: no public reply
  of it with a history has been seen, so the adapter does not read one, and universal providers can
  answer.
- A redirect or a 404 is a moved route, a firewall page is a challenge and a 429 is a rate limit.

## Notes

- Each row has a status code, a sentence, the regency or city of the station and a clock to the
  second. The page writes WIB after every clock whatever the station, though Indonesia spans three
  zones, so the clocks stay `local_time`. The pickup row carries its day with a midnight clock, read
  as the day alone.
- The reason of a failed delivery or a return, such as a name the address does not know, follows
  the sentence, as the page shows it.
- The rows also carry the bank's reference, which can hold the cardholder's name, the name of
  whoever took the card and their relation to the cardholder, and fields for a signature, a photo
  and coordinates. The parser reads none of them. The sender, a bank, is not read either.

## Limitations

- No expected delivery, no proof of delivery, and no history for waybills only the general tracker
  holds.
- The official [My NCS Android app](https://play.google.com/store/apps/details?id=com.visionaryteam.myncs)
  uses `POST ncskurir/api/trace` with JSON `{awb}` and an application-wide `Auth` header. It is an
  unused lead.

## Numbers

The card tracker's public waybills are twelve digits. The formats overlap other carriers, so there
is no number rule.
Public sample evidence is in `numbers.json`.

## Links

Tracking links open either tracker with the number in the `awb` parameter.

## Testing

`npm run test:carriers:live -- carriers/ncs-courier`, with `NCS_TRACKING_NUMBER` and optionally
`NCS_UNKNOWN_NUMBER` set outside the repository.
