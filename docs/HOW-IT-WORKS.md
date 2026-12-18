# How Second Look finds erased marks

Everything below runs in the browser tab that opened the page. The video, the captions and the saved frames never leave it.

## 1. Sampling
The recording is decoded by a hidden `<video>` element and sampled **10 times per second**. Each sample is drawn onto a canvas scaled so its longer side is **200 pixels**. Clips must be between 0.45 and 60 seconds long.

## 2. Finding red ink
A pixel counts as pen red when `R ≥ 140`, `R − G ≥ 56` and `R − B ≥ 45`. For each sample the detector counts red pixels and keeps their bounding box. A mark needs at least `max(8, 0.04% of the frame)` red pixels.

## 3. Ignoring red that belongs to the slide
- **Static red.** Red present in all of the first three samples, after the start or after a slide change, is treated as part of the slide (a logo, a red title). It is masked, with a one-pixel margin, and ignored from then on.
- **Slide changes.** A sample where more than 26% of pixels changed sharply, where red covers more than 12% of the frame, or where red forms a large filled block, is treated as a new slide. The mask is cleared and relearned, so a mark drawn where the old slide had a red logo is still found.
- **Very long holds.** Red that stays more than 10 seconds is reclassified as slide content and masked, so later marks are not swallowed.

## 4. Deciding that a mark was drawn and erased
A mark starts when enough unmasked red appears after at least two quiet samples. It ends when the red is gone for two samples in a row. It is kept only if it lasted between 0.23 and 10 seconds. If, after a one-sample dropout, red appears far from the current stroke, the first mark is closed and a new one begins, so two separate circles are not merged into one.

**Moving pointers.** Ink stays where it was drawn; a laser-style pointer moves. For each sample the detector measures how much of the previous sample's red is still red. A "mark" whose red mostly moves (under 40% kept on average, over two or more steps) is rejected.

## 5. Saving the frames
For each mark, the player seeks to the sample with the most red (the **peak**). It saves a full frame and a 4:3 crop around the mark's box. Marks are numbered in the order they were erased. At most 36 are kept.

## 6. Captions
Captions are optional (WebVTT, or SRT converted in the browser). A mark is filed under the caption it overlaps longest in time. Ties go to the caption showing at the peak, then to the earlier caption. Overlapping in time does not prove that the mark illustrates those words. Point names like "Point A" appear only for the built-in samples, whose author wrote them. For uploads, Second Look says only where in the frame a mark was and when.

## 7. Playback
By default the player pauses right after the last erase of each caption group (or after each mark when there are no captions). The student then sees the saved marks next to what was said. They can open any mark at full size, zoom in, step to the next mark, replay the moment, and return to the exact position. Turning off **Pause after marks are erased** lets the lesson play through.

The optional **Focus** setting lists only marks erased while the student was probably still reading their caption. It is estimated from the caption's word count and a chosen reading pace (120–300 words per minute). This is an estimate, not a measurement of where anyone looked.

## Known limits
- Red that appears partway through a slide and then stays, but for less than 10 seconds, can hide marks drawn meanwhile.
- A red pointer that creeps slowly can pass the persistence test and be listed as a mark.
- Marks drawn at the same moment are merged into one.
- A slide change during a mark resets detection.
- Very thin strokes in high-resolution recordings (for example a 2-pixel stroke in 4K) can fall below the pixel minimum after the 200-pixel downscale.
- Pen colours other than red are not detected.
