# Score Japan

Score Japan (流通王) parcels use enabled universal providers. There is no dedicated adapter.

Score Japan runs 流通王, an international courier between Japan and China, Hong Kong and Taiwan. Its site is
scorejp.com.

## Why there is no adapter

Its tracker, `shuka.scorejp.com/SCJTrace/`, is an ASP.NET form posted with its view state; it asks no CAPTCHA, as
its reCAPTCHA script has no site key. With no partner chosen it reads 流通王's own numbers and marks an unknown one
送り状番号誤り. Its other choices pass a Sagawa, Yamato, Fukutsu or YTO number on to that carrier. No public page
shows a 流通王 number, so a found reply has not been seen.

## Links

Its tracker takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
