# Cosmart Cargo

Cosmart Cargo (汇智通国际, Shenzhen COSMART International Freight Forwarding) is a Shenzhen forwarder known for its
Korean e-commerce lines, with air, sea and rail freight; 17TRACK lists it as HUIZT. The tracking button on its site,
szcosmart.cn, opens its page on the 运物云 (Yunwuyun) forwarding system, `fms.yunwuyun.com/routes-ywy.html` with the
tenant code `HZT`, which names the tenant 汇智通国际货运代理有限公司 (COSMART CARGO SERVICES CO.,LIMITED).

## How it works

1. `direct`: one `POST https://fms.yunwuyun.com/api/fms/bizTrace/queryTraceInfoCondition` with
   `{"tenantCode":"HZT","conditionNos":["<number>"]}`, the request the tracking page sends. No cookie, token,
   CAPTCHA or account is needed. The reply is JSON, `{success, code, result}`, with the tenant's jobs the number
   matches in `result`.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- An empty `result` is the page's "no tracking information", which is not found. A reply that is not a success is
  inconclusive.
- The page accepts a job, reference, transfer, delivery or FBA number. Only the job that names the whole number asked
  in one of those fields is read; a reply without one is indeterminate, so a job matched by part of the number is
  never shown.
- The job's rows (`bizTraceVos`, Chinese and English wording, remarks and place) and its containers' rail stops
  (`railTraceVos`) are read together, newest first, and staged by the shared wording rules.
- Rows keep their wall clocks, with no instant: the system writes no zone, and its rows come from China and the
  destination. A row with a day and no time keeps its day.

## Limitations

- No Cosmart job has been seen found: the found reply is read in the layout the page's script reads, and the
  firm's wording has not been seen.
- The pieces, weights, vessel, ports and attachments the page can show are not read.
- QYZW reads the same system through a lookup that takes no tenant code; this adapter keeps to Cosmart's tenant.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 5 to 40 letters, digits and hyphens with a digit.

## Links

The tracking page reads only the tenant from its address and looks up what is typed in its box, so there is no
tracking link.

## Testing

Set `COSMART_CARGO_TRACKING_NUMBER` (and `COSMART_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/cosmart-cargo`.
