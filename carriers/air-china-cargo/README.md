# Air China Cargo

Air China Cargo parcels use enabled universal providers. There is no dedicated adapter.

Air China Cargo (中国国际货运航空股份有限公司) is the cargo airline of the Air China group, based in Beijing. It flies its own freighters and sells the cargo space on Air China's passenger flights. Track123 lists it as 中国国际货运航空有限公司, with its site, www.airchinacargo.com.

## Numbers

Its air waybills are the prefix 999, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Air China, and eight digits. `numbers.json` holds one from a USDA APHIS inspection report. Every airline's waybills share the format, so there is no rule.

## Why there is no adapter

www.airchinacargo.com answers scripted requests with a 412 bot challenge, and its tracker asks an image CAPTCHA before each lookup. The canary checks Air China's own site, www.airchina.com.cn, for that reason.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
