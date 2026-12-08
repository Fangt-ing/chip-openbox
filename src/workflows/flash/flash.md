# Flash workflow

flash.js owns current-image selection and the Flash request. Board owns its controls; openbox coordinates the scripts → board → MCU connection.

1. Scripting supplies a generated image snapshot containing identity, target/compiler metadata, HEX, decoded bytes and, for SDCC builds, debug information (symbols, C lines).
2. select validates/copies the image; current returns a copy. An unavailable/currently stale build clears the candidate.
3. request returns unavailable without an image, otherwise "requested". openbox forwards the image to the chip view with a request number, so every press reprograms, even with an unchanged image.
4. A chip view that can execute the image's build profile (C8051F500) erases and programs its CODE memory, performs a power-on reset and answers with chip:flash; board shows that message. Other chip views refuse with an explanation, and scripts warns when its build target does not match the chip view.
5. There is no programmer transport (C2 protocol) or storage verification; programming is the simulated chip's memory only.

Use [openbox](../../openbox.html) to connect the component views.
