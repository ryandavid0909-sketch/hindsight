# Accessibility

Second Look is meant for students who follow lessons through captions, including deaf and hard-of-hearing students, students reading in a second language, and anyone who reads more slowly than the teacher talks. The aim is to keep the teacher's visual explanation available after it has been erased. **No study has measured whether it improves learning.**

## What the interface does
- Every control is a native button, link, input or select with a visible label or an accessible name. The page keeps one `<main>` landmark and one `<h1>` per view.
- Keyboard: Tab reaches every control in visual order. **Enter** or **Space** on a saved mark opens it, **←/→** step between marks, and **Escape** returns to the lesson with focus back on the mark. A skip link jumps to the player.
- Focus: a 2px ring on every focusable element. After Back or Forward, focus moves to the new view's main control or heading. The floating "saved marks below" button hides whenever focus is in the list or tools, so it never covers a focused control.
- Status changes (scan progress, pauses, errors) are announced through one polite `role="status"` region. File errors use `role="alert"`.
- Captions in the player are large (about 17–21 px), white on near-black, centred and balanced.
- Reduced motion: with `prefers-reduced-motion`, the cover shows its final state at once and no transitions run. Forced-colors mode keeps the selected state visible.
- Touch targets are at least 44×44 px, except inline text links in sentences and checkboxes, whose labels are 44 px tall.
- Contrast: body text is 4.5:1 or higher against its painted background, and the seek track is 4.0:1 against the player.

## How it was checked
`tests/check-layout.cjs` renders the cover, the guided pause, a saved frame and the open upload and settings panels. It does this at 1440, 1366, 1024, 768, 390, 375 and 320 px wide, and at 200% zoom (1366 and 1440). It fails on horizontal overflow, controls under 44 px or text under the contrast threshold, then runs a keyboard-only route. Other tests cover focus after Home, Back and Forward, and reduced motion.

## Not checked
No screen reader (VoiceOver, NVDA, JAWS), no Safari or Firefox, and no physical phones or tablets have been tested. Everything above was verified in headless Chrome. We aim for WCAG 2.2 AA but do not claim conformance.
