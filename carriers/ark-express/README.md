# ARK Express

ARK Express (方舟速递), run by ARK International Express Pty Ltd, is a Melbourne parcel line. It flies parcels from
Australia to China, clears them through customs there and hands them to a Chinese courier, China Post or EMS for
delivery, and also ships to Malaysia. It has processing centres in Melbourne, Sydney and Brisbane. Its site is
arkexpress.com.au.

## Numbers

Its waybills read `AS` and thirteen digits on the example kuaidi100 gives, and `AP`, seven digits and `AU` on a
lookup a search engine indexed. Detection suggests it for both layouts at low confidence, as each has one example, and recognition asks the order
search.
Another indexed lookup carries `ARK`, eight digits and `AU`, but the tracker said no such order exists, so it is
kept as quarantined evidence and no rule takes that shape. Neither layout is an S10 number. The number a parcel
gets for its last leg belongs to that courier or post.

## Retrieval

The adapter asks the order search, `www.arkexpress.com.au/searchOrder?orderNo=<number>`, over plain HTTP as the
site's HTTPS certificate has expired. It draws each order's answer on the server without a session or CAPTCHA:
a head with the waybill, the recipient's part-masked name, the Chinese courier's number, the signatory, the time
and ARK's own state, then rows oldest first, each a wall clock to the minute, a sentence and a place. The adapter
checks the order it lists is the number asked. For an order it does not find, the search reads
订单不存在或系统忙导致查询失败 ("the order does not exist, or the system is busy"), so the adapter reads that as
inconclusive (`portal_not_found`) rather than not found.

ARK's own rows read in Chinese and English; the Chinese courier's are quoted with its couriers' names, phones,
hotlines and a parcel point's address. The adapter keeps each sentence without the asides in brackets, the
couriers' names and the clauses that name a person, a phone or an address or begin with advice. A Chinese
courier's row takes the city it begins with as its place, as its place column names the next stop on a
departure; ARK's own rows keep their place column. The rows are staged by their scan words (`statuses.json`)
before the shared wording rules. The whole sentences give the courier of the round with their phone, the parcel
point with its address and who took the parcel.

Of the head the adapter reads the recipient's name as the page masks it, the signatory once the parcel is
delivered, and the Chinese courier's number, which the page shows in full behind a button. The courier is the one
the rows name, or the one whose number it is beyond doubt. ARK's own state is left out: it reads 送达
("delivered") while the parcel still waits at a parcel point.

A second tracker, `GET express.arkexpress.com.au/q?s={number}`, answers over HTTPS but does not find kuaidi100's
example.

## Links

The trackers open numbers from the `orderNo` parameter of `/searchOrder`, on www.arkexpress.com.au and its
`mel` and `en` subdomains, and from the `s` parameter of `/q` on express.arkexpress.com.au. The portal link goes
to express.arkexpress.com.au, which answers over HTTPS.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/ark-express/adapter.live.test.ts
```

`ARK_EXPRESS_TRACKING_NUMBER` replaces the first public sample, and `ARK_EXPRESS_UNKNOWN_NUMBER` the invented
number.
