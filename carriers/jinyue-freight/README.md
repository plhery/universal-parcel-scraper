# Jinyue Freight

Jinyue Freight shipments are tracked on its own tracker.

Jinyue Freight (上海今越国际货运代理有限公司, 今越国际), based in Minhang, Shanghai, forwards ocean and air freight,
international express and cross-border e-commerce shipments. Its site is jinyuefreight.com.

## Numbers

No public page shows one of its numbers, so there is no rule.

## How it works

The site's 物流追踪 page asks `jinyuefreight.com/prod-api/front/track/public/query?no=&lang=` without a session or
CAPTCHA. The reply's `data` holds the customer, waybill and onward numbers, the destination, the dates, a status
key and the scans with their status or words, their time or day and their place. A lookup that fails to reach the
tracker or hangs gets one more try.

- Code 500 "未找到相关运单信息" is the tracker's answer for a number it holds no waybill under: not found.
- A shipment without scans has no history yet. Another code, or a shipment none of whose numbers is the one asked,
  is inconclusive; a 401 or 403 code is a refused guest lookup. HTTP 429 is a rate limit, and another HTTP
  answer an unavailable tracker.

## Notes

- The page answers a customer, waybill or onward number, so any of the three binds the answer to the number asked.
- The status keys are those the page's script labels (`trackStatus`). `completed` (已完结) and `unknown` move
  nothing: a closed file does not say whether the shipment was delivered. The shipment's own key leads when it maps
  to a stage; otherwise the newest scan that moves the shipment does. A scan headed by words is staged by the
  shared wording rules.
- A scan time with an offset is kept as that instant. A time without one keeps its wall clock, and a day its day:
  the lanes cross several countries, and the reply does not say whose clock it is.
- The onward number is kept for the last-mile carrier. The destination is a place name: it is kept as given, with
  its country when it starts with one. The estimated delivery is a bare day, kept until the shipment is delivered or
  returned.
- No public number is known, so the found reply is synthetic, in the layout the page's script reads.

## Links

`jinyuefreight.com/track?no=` opens the tracking page and looks the number up.

## Testing

Set `JINYUE_FREIGHT_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/jinyue-freight`. The not-found check asks an invented number, or
`JINYUE_FREIGHT_UNKNOWN_NUMBER` when set.
