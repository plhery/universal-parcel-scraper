# Feibao Logistics

Tracks Feibao Logistics (飞豹快运, formerly 中铁飞豹快运), a less-than-truckload network with hubs
across China, through the goods tracking page on its site.

## How it works

The tracking page at `http://www.fb56.com/GoodsTrace/indexNew` posts the form `code=&word=<waybill>`
to `http://www.fb56.com/GoodsTrace/GetOrderAjax2`. The page carries a slider captcha, but its script
skips it while `checkType` is `'0'`, and sends an empty code. `direct` sends the same request with no
session, captcha or account. The site answers over HTTP only. A request that fails to reach the
server gets one `retry` in the rest of the budget. A bare `1`, which the script reads as a wrong
captcha code, is a challenge.

The reply holds one track for the waybill, whose rows must all name it; an unknown waybill comes
back with no track. Each row has a status number, its station, the next station and an instant as
`/Date(ms)/`. The adapter words a row as the page's script does: arrived at, sent from one station to
the next, out for delivery, signed for or refused. The station is the location, except on a
signature row, whose station column holds the masked signatory. The sender, the recipient, the
signatory and the driver of the round with their phone have their own fields. The reply's second list,
`consignList`, has the waybill's record, which gives the delivery address and the signatory in full.
The recipient's phone, the sender's address, the goods and their weights are left out: 0.1 stands
there for several crates. Rows of other bill types, which the page hides, are skipped.

## Limitations

Waybills are F and eleven digits, or twelve digits, shapes other carriers share, so the carrier is
never detected and needs explicit selection.

## Links

The search link is the goods tracking page (货物追踪) on www.fb56.com, and the help link its contact page
(联系我们), over plain HTTP as the site serves no HTTPS.

## Testing

`FEIBAO_LOGISTICS_TRACKING_NUMBER=… FEIBAO_LOGISTICS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/feibao-logistics`
