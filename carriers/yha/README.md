# YHA Logistics

YHA Logistics (越航物流) is a Shenzhen forwarder with offices in Hong Kong, the United States and Australia, shipping
through the express integrators, Amazon FBA and its own air and sea lines. Its site is yha56.com.

## How it works

1. `direct`: one `GET https://www.yiwenjin.cn/system-service/api/trace/getTraceList?queryType=1&jobnos={number}&noList={number}`,
   the request the tracking page `www.yha56.com/page/indexDetail/indexDetail2.html` makes. www.yiwenjin.cn is
   越航数字智能, YHA's own system: its home page carries YHA's name, and YHA's site sends customers there to sign up.
   No session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- The reply lists one entry per number in `noList`, in order, without naming the number. The adapter asks one number
  and reads a list of exactly one entry; any other count is refused.
- An entry without a manifest or a row is the answer for a number YHA does not hold. A manifest without a row yet is
  listed without a history. Any code but 0 is an unfinished lookup.
- Rows keep their wall clock, newest first, with their place, as the reply gives no zone. A row's status (轨迹状态)
  is its code; it stages the row by the shared wording rules, or the row's record (跟踪记录) does.

## Limitations

- No YHA waybill has been seen found under a public number: the found reply is read as the tracking page reads it,
  and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No destination, delivery carrier or delivery estimate.

## Numbers

No public page shows a YHA number, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page opens the number from its `manifestId` parameter.

## Testing

`YHA_TRACKING_NUMBER=… YHA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yha`
