# OneExpress

OneExpress (一速递) carries parcels between Australia and China. Its warehouse is in Acacia Ridge, Brisbane, with
drop-off points in Sunnybank and St Lucia. Track123 and 17TRACK list it as One Express, with its site,
www.one-express.cn. Tracked through that site's tracking form, behind a four-digit verify code.

## How it works

1. `direct`: `GET https://www.one-express.cn/app/Index/verify` draws the verify code and opens the PHP session the code
   is kept in. The shared text model reads it, and one `POST` of `number`, `verify` and `act=do` to `/app/Index/track`
   returns the parcel's page.

- A refused code gives a jump page that says 验证码错误. The adapter then takes a new picture in a new session, four
  pictures in all within the lookup's budget, and skips a reading that is not four digits without sending it. When none
  is accepted the lookup fails as a challenge whose message counts the refused and unread pictures.
- The parcel's page names the number in its first button, 一速递单号, which must be the number asked. 单号【…】未找到追踪信息
  is the tracker's answer for a number it does not know, and is read as not found when it names the number asked. A page
  with neither is a changed page.

## Notes

- The code is four digits crossed by lines and dots on a picture of 50 by 22. The shared model takes the digits' slashed
  zeros for letters, so the worker's `one-express-au` profile reads digits alone. It read 31 of 37 pictures
  labelled by eye.
- Rows are wall clocks without a zone, most with the country ahead of the text ("CHINA: …"). A row in a country that keeps
  one clock is on that clock, which gives the instants 17TRACK gives. The label's row names no country and keeps its wall
  clock.
- The second button, 派件方单号, holds the delivering carrier's number, or 暂未更新 until there is one. The delivering
  carrier is reported only when detection is sure whose number it is, as the page does not name it.

## Limitations

- No delivery estimate, weight, service name, destination, sender or recipient.
- The form only answers a post with a session's code, so the catalog gives no tracking link.

## Numbers

DG and twelve digits is a low suggestion: OneExpress's tracker answers such a parcel, and no other carrier's rule takes
the shape. No public page shows a number or states the layout. Recognition asks the tracker, whose not-found is clean and
which answers without a browser. The adapter takes explicit selection of any number of 8 to 30 letters and digits.

## Links

The search link is the tracking form, and the help link the contact page (联系我们), with the warehouses, the shops and
their phone numbers.

## Testing

`npm run test:carriers:live -- carriers/one-express-au` checks that EMS's public sample reads as not found, and tracks the
parcel in `ONE_EXPRESS_AU_TRACKING_NUMBER` when it is set.
