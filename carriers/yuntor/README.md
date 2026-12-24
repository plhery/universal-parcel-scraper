# Yuntor Logistics

Yuntor (芸拓国际物流) ships Takealot sellers' goods from its Guangzhou consolidation hub to South Africa by air and
sea. Its site is yuntuoex.cn and its tracker track.yuntuoex.cn.

## How it works

1. `direct`: one `POST https://track.yuntuoex.cn/api/track` with `{"numbers":[number]}`, as the tracking page asks
   it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply gives one result per number with its `state`: only NOT_FOUND is not found. FORMAT is a number Yuntor
  does not take, BUSY a lookup that did not complete, and HTTP 429 the page's "too many searches".
- Rows keep their Chinese wording, or the English one when that is all a row has, as the page shows them in
  Chinese by default. A time that states its offset keeps it; one without is kept as a wall clock.
- Status codes are staged by Yuntor's map, taken from the page's own groups. UPDATED, the page's catch-all, is
  left to the shared wording rules. The shipment's own status code leads its stage.
- The destination is kept as the page shows it, or as its country when it is one. The Takealot purchase order and the
  delivery photo are not kept.

## Limitations

- No Yuntor shipment has been seen found under a public number: the found reply is read as the tracking page reads
  it. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a Yuntor number, so there is no rule and detection never offers the carrier. The adapter takes
the page's own shapes: the line haulier's BUF waybills and Yuntor's YT numbers.

## Links

The tracking page reads no number from its address, so the catalog links to the page itself.

## Testing

Set `YUNTOR_TRACKING_NUMBER` (and `YUNTOR_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/yuntor`.
