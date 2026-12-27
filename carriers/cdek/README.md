# CDEK

Tracks CDEK orders through the guest lookup that CDEK's app and its order page on `my.cdek.ru`
use, and through the site's tracker on `www.cdek.ru` for orders handled in Kazakhstan, which that
lookup does not know.

## How it works

The app and the page at `my.cdek.ru/lkfl/order/{number}` ask the same service,
`GET https://my.cdek.ru/api/lkfl/v3/tracing/trackInfoBeta/{number}`. It needs no account, key,
cookie or phone confirmation, and it accepts a plain client. A request that fails to reach CDEK
is sent once more within the budget.

The tracker on `www.cdek.ru` sits behind ServicePipe's bot check, which refuses a plain client
with HTTP 403. Its page asks `GET /api-site/track/info/?track={order}&locale=ru&token=&phone=`.
For an order numbered `AK-` and nine digits that the app's service does not know or cannot answer
for, the adapter opens the page `/ru/tracking/?order_id={order}` in TRAWL's browser, which passes
the check, and reads the page's own reply to that request. TRAWL's helper takes that page for one
whole order of that layout and leaves pictures, fonts and measurement unloaded. The number
arrives without its hyphen, and the adapter puts it back.

A number the service does not know comes back as HTTP 404 with the code
`tracing.cant_determine_order`, so it is not found; any other 404 is a transport failure. The
service's tracking limit and HTTP 429 are rate limits, its "try again later" is inconclusive, and
ServicePipe's page is a challenge, even with HTTP 200. Other HTTP errors and malformed replies
keep their own failure kinds. Recognition over HTTP uses the same lookup, and only for the
eleven-digit numbers below.

The site's tracker answers an order it does not know with HTTP 404 and the code
`cant_determine_order`, which is not found; any other 404 is a transport failure. A refusal by the
bot check is a challenge, HTTP 429 a rate limit, and a page that never asked for the order a
challenge.

## Numbers

The adapter takes 5 to 40 letters and digits, as the app checks them. CDEK's own order numbers
are ten or eleven digits, and the reply must name the whole requested one. CDEK also finds an
order by another number it links to it, such as the international postal number of a parcel from
abroad, and answers with the order's own number, which becomes `canonical_tracking_number`.
Eleven-digit numbers are shared with several carriers. CDEK's own count up from `10`, as its
public numbers do, so detection offers CDEK beside the others for an eleven-digit number starting
`10` and claims none of them. A ten-digit number is offered to nobody, and the adapter answers when
a parcel is filed under CDEK.

An order numbered `AK` and nine digits, with or without the hyphen, is offered to CDEK beside GLS
Italy, whose numbers are two letters and nine digits too, and claimed by neither. CDEK confirms
such an order in the browser phase of recognition alone, on the site's tracker through TRAWL:
the app's service does not know it, and an answer that it is missing would keep the site from
being asked.

## Notes

The reply lists the order's milestones, such as created, in transit, with the courier, ready for
pickup and delivered. Each has a code, Russian wording and a clock, and holds its scans grouped by
city. The adapter reads every scan, and a milestone without scans as an event of its own. It
keeps CDEK's code, maps it and gives the city as the place. Milestones the order has not reached
yet are marked as future, as the app reads them; they are not scans and are left out. Clocks are
UTC instants. "Не вручён", the end of an order that did not reach its recipient, is
an exception. When the reply's notes also say that the return to the sender was made out, the
order is on its way back.

The site's reply has the same milestones and codes, with unreached ones marked as not completed,
and the scans within each grouped by city. It dates them by their day alone, so those scans keep
their day. The current milestone also carries the instant it was set; when it has no scans of its
own, its event takes that instant.

Providers relay CDEK's scans as labels naming the leg of the trip, such as "Принят в городе
отправителя" and "Вручено", without a code. A scan filed under CDEK's name takes its stage from
these labels and keeps the relayed wording.

The recipient's initials and address are read, the pickup code when the reply gives one, until the
order is handed over or ends, and the last day of storage while the order waits: the app's service
gives the instant it ends at the office.
The recipient's office is the pickup point while the order waits there and once it is collected; the
site's reply gives that office no name, so its address stands alone. The office's country, or the
address's in the site's reply, is the destination. The sender's address and office,
the offices' phones and coordinates and payments are not read. The site's reply gives no
pickup code, and its weight is not read either.

While the order waits, the app's service also tells when the office is open: its week, its holidays and
its shorter days by date, on the clock of the office's city as that city's scans name it. Hours that
can't be read whole are left out, and so are the site's, whose reply has not been seen to name an
office's holidays.

While the order is on its way, the expected delivery is the slot agreed with the recipient for the
courier, on the recipient's clock (the newest scan's city's when the reply names no office), or else the
day its tariff has it delivered by, which can be a day or two off either way. A day that
passed without a visit stays, as the reply still names it; that of a failed visit, or of the wait at an office, is over. The site's reply gives the tariff's day; its agreed day
(`deliveryAgreementDate`) was not seen filled and is named as an unread estimate when it is.

## Limitations

The anonymous reply hides what CDEK shows only to the signed-in recipient, such as the pickup
code. The adapter reads no weight or proof of delivery. Future milestones, the
service's tracking limit and "try again later" answers, and its replies for other services'
numbers were not seen live; the adapter follows the app's code for them.

The app's service does not know every order the site's tracker shows. An order handled in
Kazakhstan with a number of `AK-` and nine digits is unknown to it, with or without the hyphen, so
its scans come from the site, by day, and only where TRAWL is configured. Orders handled in
Belarus and Serbia were not checked, and the site is not asked for them.

## Links

The order page on `my.cdek.ru` (`/lkfl/order/{number}`) and the site's tracker on `www.cdek.ru`
(`/ru/tracking/?order_id={number}`, in any language) name the order.

## Testing

Set `CDEK_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/cdek/adapter.live.test.ts`.
Optionally set `CDEK_UNKNOWN_NUMBER` to check a number the service does not know.
