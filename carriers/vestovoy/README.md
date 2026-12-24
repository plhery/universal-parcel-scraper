# Vestovoy

Vestovoy orders are tracked on its tracker, a form of the PostService platform.

## Numbers

Vestovoy is a Moscow courier that delivers for online shops and marketplaces. Its tracker asks
for the order code ("шифр заказа") the shop registered, so the input depends on the sender. The
corpus keeps one code that Vestovoy's own delivery text message quoted to a recipient: three
letters, a space and ten digits. One report does not show whether the letters belong to the
carrier or to the shop, so no rule claims the layout and the gap is declared. Marketplace order
numbers quoted in reviews stay out: the same report shows a shop order number that differs from
the code Vestovoy used.

## How it works

The tracking page embeds a form from the PostService platform at
`nextgen2.postsrvs.ru/lk2/5/tracking/cipher`, which opens a session; the form posts `{"cypher": code}`
to `/lk2/tracking/cipher/get` without a CAPTCHA. The adapter opens the form, then posts the code with
the form's session cookies, upper case and with its spaces kept as single spaces. A lookup that fails to
reach the tracker or hangs gets one more try.

- `success: false` alone is a code the tracker does not hold: not found. The form words it "Заказ не
  найден".
- An order without history rows has no history yet.
- `success: false` with anything beside it is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer, a redirect included, an unavailable tracker.

## Notes

- The summary rows are labels and values the shop fills. The recipient's name and address are read; the
  other rows and the history's notes, which can hold a phone, are dropped. Statuses carry no codes, so the
  shared wording rules stage them.
- A history row's time without an offset is kept as a wall clock, as the form shows it.
- The tracker no longer holds the code in the corpus, so the found reply is synthetic, in the layout
  the form's script reads.

## Links

The tracking page embeds a form on the carrier's platform host that posts the code and draws
the history in place. No address opens one parcel.

## Testing

Set `VESTOVOY_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/vestovoy`. The not-found check asks an invented code, or
`VESTOVOY_UNKNOWN_NUMBER` when set.
