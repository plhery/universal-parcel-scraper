# TumaBoda

TumaBoda parcels use enabled universal providers. There is no dedicated adapter.

Tuma Boda Limited of Nairobi delivers parcels across Kenya and shows the rider's position live. It
is on the Communications Authority of Kenya's register of licensed postal and courier operators.

## Numbers

No public page shows a whole tracking code. The form's example is a placeholder, so there is no
rule.

## Why there is no adapter

The tracking page shows a code's result in a frame from `/embed/track/<code>`. With no public
code to check its replies against, there is no adapter.

## Links

The tracking page reads no code from its address, so the catalog sends people to its form. The
embed address takes the code in its path, but shows only the frame's map and details.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
