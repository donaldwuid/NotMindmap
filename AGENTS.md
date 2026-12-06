# NotMindmap development

## Feature priorities

Use this order when prioritizing product polish and verification:

1. Desktop and mobile experience and verification, especially keyboard and pointer input on desktop and touch input on mobile.
2. Editable tables.
3. Summaries.
4. Labeled cross-links.
5. Boundaries.
6. Other features, including focus, search, and reference previews.

When adding a significant user-facing feature or changing what an existing feature enables, update the README in the same change. Order standout features by how directly they help readers understand the logical organization of a Markdown document. Lead with features for navigating the hierarchy and understanding relationships between ideas. Describe the benefit to the reader and keep routine mind map operations to a short line below the screenshot.

## Markdown and the map

- The map renders the logical hierarchy of one Markdown note. Headings, list items, and standalone content blocks all participate. Under a heading, render prose and a standalone table as sibling nodes in source order. Keep ordinary prose when moving nodes, and preserve blank-line boundaries without accumulating blank lines on repeated moves.
- Store document content and relationships in the Markdown file. Prefer native Obsidian Markdown syntax where it fits. Add block IDs only when a persisted relationship needs them, and preserve existing IDs. Keep camera, layout, and theme state in the view. Table sorting is a preview until the user explicitly applies that order to Markdown.
- Node editing may keep a local draft until the user commits it. Save through the existing Markdown update path, then render the saved document. For image paste, let Obsidian handle the attachment and use the final link it writes into Markdown, including changes made by other plugins. A link arriving through any Markdown edit should render through the same path.
- Keep tables editable in the map. Large tables scroll inside the node with the header and first column frozen. Start vertical scrolling above 70% of the viewport height. Row and column reordering must move the corresponding Markdown cells and alignment together.

## Mind map layout and visual hierarchy

- Use the right-facing tree as the layout. Dragging changes logical placement as a child or as a sibling above or below, with a guide showing the pending relationship. Make the parent–child tree and sibling groups visually primary. Use fixed spacing by relationship, with tighter vertical spacing within a sibling group, more space between roots, and horizontal room for branch connections.
- Boundaries group existing nodes and follow their positions. Labels are optional. Boundaries and weak arrows are overlays. Creating, selecting, editing, or removing them must preserve node positions and the camera. Place temporary controls over the canvas to keep its viewport stable.
- Hide weak arrows when either endpoint is folded out of view. In bottom mode, temporarily raise an arrow and show its midpoint label on interaction. Top mode keeps arrows and their labels above the nodes. Keep a summary and its brace visible when its source branch folds. A summary can have children and has no sibling insertion actions.
- Keep the theme's Markdown reading-view heading colors. Tint a heading root's fill with its heading color and adjust the fill to maintain 4.5:1 contrast. Use the theme accent for roots without a heading level. Use each relation's shape as well as its color to identify it, with a target of 3:1 contrast for relation strokes.

## Editing, controls, and view state

- Keep nodes visually quiet. The inline child `+` is the only add button on a node. Put folding closest to the node and `+` just to its right when both appear. Keep `+` close on its own and clear of children. Show the count pill in the folded state and hide `+` there. On desktop, reveal the fold control on hover and `+` on selection.
- Keep the toolbar left-aligned. Start with `← Markdown` on desktop and `← M↓` on mobile, then Undo/Redo, then Add child / Add sibling below / Add sibling above. Keep those groups visible on narrow screens. Give folding the first available space on the toolbar. When it cannot fit on the same row, include it before search in the `…` overlay. Opening the overlay must preserve the canvas viewport. Keep node-specific secondary actions in the node menu. On mobile, use long press for that menu and put Move node and the add actions above Cut/Copy.
- The toolbar must add a child or either sibling while the node is being edited. Save the text and insert relative to that same node in one Markdown operation, then focus the new editor. Account for mobile blur occurring before click so the tap reaches the insertion path. Double-click or double-tap node text to edit. Select all of the default `New node` text for immediate replacement. Tapping empty canvas commits the edit.
- Apply selection-based commands to the actual selection. Marquee selection that hits a folded card alone selects the card. Including its count pill also selects its hidden descendants and highlights the pill. Use the same selection for summaries, cut, and copy.
- On desktop, left-drag on empty canvas starts a marquee. Right-drag pans freely, including from a node. A stationary right-click opens the context menu. Plain wheel input moves the canvas vertically and Ctrl+wheel zooms. On mobile, preserve tap, drag, pinch, and long press as distinct gestures.
- Treat **Mindmap Mode (by NotMindmap)** as a note view. Keep its entry by the native Markdown modes, with a fallback when Obsidian's menu ordering changes. Preserve the cursor node, zoom, and camera when switching back and forth, with a subtle pan only if the target needs revealing. On a fresh mobile entry, place the root in view. Keep the new editor visible after insert, including when the keyboard reduces the visible area.
- Focus Branch limits the tree to one branch. Focus Node is a read-only view of the same layout with a viewport-space shadow layer over the map. Keep the canvas, current card, and its logical ancestors at their normal colors. Light the ancestor cards in place and let users click or tap them to move up the hierarchy. Extinguish descendants immediately when an already-lit ancestor becomes current. Composite a non-interactive black shadow over the scene with ordinary transparency, clearing the lit areas to expose the original theme colors. Keep a low ambient brightness with a broad falloff into the surrounding shade. Trace existing parent–child curves in the same layer. Keep the compositing independent of CSS blend modes so a mobile compositor cannot expose a white illumination bitmap. Preserve the source cards, text, controls, and branch strokes and their normal selection styling. Use interaction state to keep focus read-only. Start from the first root when there is no single selected card. Move one broad spotlight directly between cards with distance-based timing. Start and finish at zero speed and match the camera easing to the beam. Use Shift+Space to go back through actual visits and Space to replay forward history before continuing traversal. Include ancestor clicks, search jumps, and directional moves in that history. Default to breadth-first. A successful child move switches to depth-first and a sibling move switches back to breadth-first. Map Left/A to parent, Right/D to first child, and Up/W and Down/S to adjacent siblings. Arrange the direction arrows in the keyboard layout on desktop and touch, with Up above Left, Down, and Right. Use the same direct navigation for pointer and keyboard. Keep search available for longer jumps. Keep transient folds and search jumps local to node focus, and restore the previous view on exit. Respect reduced motion.
- Keep linked-note previews inside their own map viewport. Dismiss the preview when leaving that map or interacting elsewhere in it, and let each open map manage its own preview.

## Regression tests

- After plugin changes, build with `node build.cjs`, install `main.js`, `styles.css`, and `manifest.json` into the local development vault's existing NotMindmap plugin directory, and reload the plugin so the user can try it. Do this independently of running tests.

- Add or update a regression test in the same change as a new feature, behavior change, or bug fix. For a bug fix, verify that the test fails before the fix when practical. Documentation-only changes need no behavioral tests.
- Use `tests/markdown.test.cjs` for parsing, serialization, and Markdown round trips. When a change affects existing note syntax or nearby content, include it in the fixture and verify that it survives.
- Use `tests/obsidian.js` for mind map interactions. Drive the same keyboard, pointer, or menu actions a user would take, and assert the resulting DOM or SVG state. If the action writes to the note, also check the saved Markdown. For example, a table column drag should move its header, alignment, and cells together. Folding a branch should hide weak links to its hidden nodes and keep its summary visible.
- For mobile regressions, exercise a narrow viewport and realistic event order. For toolbar insertion, simulate pointer down, editor blur, and click, then verify both the saved text and the placement of the new node. Report phone-width integration, browser touch input, and physical device verification according to which actually ran.
- Run the full suite when the user requests testing, before a push, or once at the end of a large change such as a cross-cutting refactor. Use the one-command build, install, and test workflow in [tests/README.md](tests/README.md). If Obsidian is unavailable, run `node test.cjs` and report that the Obsidian cases remain unverified.
