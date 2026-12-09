# Pageflow design

Pageflow turns a client's answers into a landing page. The page is the colourful thing on screen; the interface around it stays neutral and quiet.

## Principles

1. **One next step.** Each screen has one primary button, in ink. Everything else is secondary, a ghost button or in a menu.
2. **Show the page, not a description of it.** Cards, pickers and history use real renders.
3. **Space and type before lines and boxes.** Group with distance and weight. Never put a card inside a card.
4. **Say it plainly.** Sentence case, verbs on buttons, no jargon (slot, manifest, run). Errors say what happened and what to do.
5. **Nothing moves without a reason.** Motion shows where something came from or that work is in progress.

## Tokens (`web/src/styles.css`)

| Token | Value |
|---|---|
| Surfaces | `--canvas` behind, `--surface` for content, `--raised` for floating layers, `--sunken` for wells |
| Text | `--ink`, `--ink-2` supporting, `--ink-3` quiet. All reach 4.5:1 on the surfaces they sit on |
| Accent | Cobalt, for focus, selection, links and live progress only. Never for decoration or primary buttons |
| Lines | `--line` separates, `--line-control` (3:1) outlines inputs |
| Status | `--success`, `--warning`, `--danger`, always with a word |
| Type | Instrument Sans: 12, 13, 14 (base), 16, 20, 28 and a fluid 30–40 for welcome headings. Weights 450, 550, 600 |
| Space | 4px steps, `--s1` to `--s24` |
| Radius | 6, 8 (controls), 12 (panels), 18 (composer, dialogs) |
| Elevation | `--shadow-float`, only on menus, dialogs and toasts |
| Motion | 120ms for state, 220ms for entry, one ease-out curve; off with reduced motion |

Light and dark use the same token names through `light-dark()`. Controls are 36px high, 44px on touch screens.

## Component rules

- **Page** sets the title, back link, actions and width. Lists are rows with a hairline, not cards. Cards are only for things with a picture.
- **Field** owns label, hint and error. Placeholders are examples, never labels.
- **Dialog** is for a decision or a short form. **Popover** and **Menu** are for choices. Long work gets its own screen.
- **Toast** confirms something that is already done, with Undo where it can be undone. Undo reverses that one change and keeps later edits. Toasts render inside the top dialog, so they always work.
- When a pressed button disappears, focus moves to the nearest heading or control that remains.
- **Confirm** before anything that deletes, unpublishes or can't be undone, naming the item. The safe button has focus.
- **Switch** acts at once. **Checkbox** waits for submit.
- **Loading** uses skeletons shaped like the content. **Empty** says what belongs here and offers the one action. **Error** keeps what was already on screen when it can.
- **Assistant text** is plain on the page; only people's messages get a bubble. Steps fold into one line when finished.
- **Breakpoint** is 48rem. Below it the sidebar becomes a drawer and the builder shows chat *or* page.
- **Keys:** Ctrl/⌘ K for everything, G then H, C, F, T or S to move, Enter to send, Shift Enter for a new line.

## References

| Source | Principle taken | Shaped |
|---|---|---|
| Grok: [empty state](https://mobbin.com/screens/f53f0654-607c-45e6-8533-1babfb09a1e3), [conversation](https://mobbin.com/screens/f5f415eb-08da-4177-a637-1ef54a2782ac), [stop](https://mobbin.com/screens/ebd925f1-d47e-4a0f-b034-ae9d95bdc50b) | One composer carries the screen; send becomes stop in place | Dashboard prompt, chat, builder chat |
| Linear: [projects](https://mobbin.com/screens/fb06f720-0dcd-423f-bba9-83b54701bc4c), [menus](https://mobbin.com/screens/f71cec1e-a119-485b-9164-969169030e1a), [search](https://mobbin.com/screens/a2f96ae5-202c-4747-a959-d33d7e5c0f72) | Sidebar on the canvas, content on an inset sheet; dense rows; results grouped by type | Shell, lists, command menu |
| Notion: [publish](https://mobbin.com/flows/d3b30d0f-a3df-44b3-b6b4-9afd1e380454), [share](https://mobbin.com/flows/5459d6ef-38c0-4a55-bf1e-329cca6d4bdd), [sign-in](https://mobbin.com/screens/ef4aba01-ca49-4180-9ef3-96c3fc6be970) | Publishing is one small panel: address, who can see it, one button | Publish panel, inline titles, auth |
| Apple: [account](https://mobbin.com/screens/76491090-febf-4d46-8095-59f992a82b66), [headings](https://mobbin.com/screens/f9d48882-84e3-4b13-9900-61ee065a78a7) | Large, tight headings with room around them; a second tone instead of a subtitle box | Setup steps, settings, page headings |

**Closest matches used where Mobbin had a gap**

- My searches found no Notion form builder. Question editing follows [Typeform](https://mobbin.com/screens/6a97e76a-c1da-48b8-bd10-5388b9bb741f), [Kajabi](https://mobbin.com/screens/ddc27d82-eae1-4166-8af6-4deca6b4efd6) and [Dovetail](https://mobbin.com/screens/968fd584-9965-4cdc-8967-b1e3515049fa).
- No open Linear command menu came back, so its menus and search results stood in.
- Apple results were still images, so motion values are our own.
- Chat beside a live page was studied in [Figma Make](https://mobbin.com/screens/5cb94511-5290-4d22-bb48-0ce98cd5dcdc) and [Retool](https://mobbin.com/screens/12c139cc-ca21-439d-9b1d-9e365fffcd03).
