# Bangguo Tianxia

Bangguo Tianxia (邦国天下货运, 深圳邦国天下货运代理有限公司) is a Shenzhen forwarder of Amazon FBA first-leg freight by
air, sea, rail and truck, and international express; 17TRACK lists it as BANGGUOTIANXIA. Its site, fcintl.cn, links
this tracker as its 运单轨迹追踪 page and the same host's client login.

## How it works

Its tracker at `bgtx56.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Kingtrans tenants answer requests in quick succession with HTTP 403 and `此请求访问太过频繁`; that is a refusal,
  never not found.
- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The weekly canary probes the tracker page.

## Limitations

- No Bangguo Tianxia parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `BANGGUOTIANXIA_TRACKING_NUMBER` (and `BANGGUOTIANXIA_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/bangguotianxia`.
