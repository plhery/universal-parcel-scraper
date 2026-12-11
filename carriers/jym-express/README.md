# JYM Express

JYM Express parcels use enabled universal providers. There is no dedicated adapter.

JYM Express (加运美速递) is a domestic express network from Humen, Dongguan, carrying factory, business and e-commerce parcels across Guangdong and the rest of China. 17TRACK and TrackingMore list it as JYM Express or Jym56, with its site, www.jym56.cn.

## Numbers

Its tracker's own pattern, from `/web/jymApi/bill/findBillCodeRegExp`, takes JYM and eleven or twelve digits beside several all-digit and other carriers' layouts. Only the JYM layout is distinctive, and a rule selects JYM Express for it. The other layouts belong to other carriers or are shared, so no rule claims them.

## Why there is no adapter

Its tracker posts the number to `/web/jymApi/bill/findBillTrace` only after a slider CAPTCHA and the last four digits of the recipient's phone, so it needs recipient data.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
