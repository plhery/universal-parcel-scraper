# Fixtures

`delivered.json` is synthetic: the reply of the system's `getTrackingByNos` for one number as
CTTYEX's and LinHan's trackers give it, a JSON array with one item, its summary status and
countries in Chinese and the scans in English, newest first, from the order data in China to the
delivery abroad. Rows abroad open with the town, and the delivery with the postcode too; one row
is listed twice. Its number, towns, postcodes and clocks are invented.

`not-found.json` is Chuanshanjia's answer for another tracker's public number, which it does not hold,
with that number replaced by an invented one.
