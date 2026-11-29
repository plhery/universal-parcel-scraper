# Fixtures

- `cherry-hill.json`: the service's reply for Kuaidi100's test number in `numbers.json`, a waybill from the
  Cherry Hill warehouse handed to Yunda. Its first row is the platform's note, dated when it asked, that Yunda did
  not answer it.

The reply keeps everything but the recipient's city in `endcity`, written `*`. Its `phone` is empty.

The service answers a number it does not know with an empty body; the not-found tests write that synthetic
answer inline.
