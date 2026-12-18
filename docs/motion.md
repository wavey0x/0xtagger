# Interaction and motion

Feedback belongs to the action that caused it. Keep the target under the pointer, keep text in focus, and let the next action interrupt a confirmation. Shared timing lives in [motion.css](../extension/motion.css). A press takes 65 ms, a tint or reveal 110 ms, a change of place 180 ms, and an acknowledgement 240 ms. They share the same easing curve.

| Interaction | Feedback |
| --- | --- |
| Find wallets on a site | Insert labels and controls quietly. Leave the original text, links and copy actions in place. No entrance animation on a scan, refresh or route change. |
| Hover, focus or press | Tint the active control. The inline tag tilts slightly on hover and settles when opened. Press feedback scales the icon or primary button inside its hit area. Keyboard focus stays visible. |
| Open an editor, dialog or menu | Fade and settle the shadow at the final coordinates. Keep the editor in view while its row scrolls or disappears. Close immediately so the next click can reach its destination. |
| Change a switch, network or appearance option | Slide the switch or selected segment, rotate the disclosure arrow, or draw the selected check. Show the resulting state directly. |
| Search or navigate | Keep filtering still. Use a short directional transition for result details, the editor, settings, connection and return navigation. |
| Add, remove or reorder a tag | Bring in one new field. Mark removal in place with Undo. During drag, move the held row with the pointer and slide displaced rows into their slots. Escape cancels. Alt + Up or Down reorders from the field. |
| Save or copy | Draw a check on the affected control. An explicit save gets a brief green confirmation before closing. Moving on or adding another line never waits for it. A copy check stays for 1.5 seconds and clears when its address changes. |
| Review an import | Reveal the drop target while carrying a file. Fade in the review once. Strike through unchecked rows in place. Show partial selection on the shared checkbox. Page changes stay immediate. |
| Sync, validation or conflict | Spin only during a slow manual refresh. A refused write can nudge once. Retain the draft and explain the issue in text. Show conflicts in place. |
| Hints and disclosures | Wait for a brief pause before showing a useful hint. Clear it on input, scrolling or removal. Reveal details without moving the trigger. |

With reduced motion enabled, controls use their final state immediately. Checks, focus outlines, error text and direct pointer tracking remain. The extension applies its reduced-motion reset only inside its own pages and shadows.

For a manual pass, use a narrow viewport and a long list. Switch wallets quickly, reorder with the keyboard, scroll a nested panel while typing, replace the underlying row, and change the motion preference mid-action. Verify the wallet, draft, focus and native page actions after every interruption.
