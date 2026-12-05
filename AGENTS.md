# NotMindmap development

## Feature priorities

Use this order when prioritizing product polish, verification, and README coverage:

1. Desktop and mobile experience and verification, especially keyboard and pointer input on desktop and touch input on mobile.
2. Editable tables.
3. Summaries.
4. Labeled cross-links.
5. Boundaries.
6. Other features, including reference previews, branch focus, and search.

Keep routine mind map operations to a short line below the README screenshot and use the standout features section for the priorities above.

## Mind map layout and visual hierarchy

- Markdown is the source of truth. Keep layout, camera position, and theme colors in the view.
- Make the parent–child tree and sibling groups the primary visual structure. Use fixed spacing by relationship, with tighter vertical spacing within a sibling group, more space between roots, and horizontal room for branch connections.
- Boundaries and weak arrows are overlays. Draw their lines, labels, and handles within the space the tree already provides. Creating, selecting, editing, or removing them must preserve node positions and the camera. Place their temporary controls over the canvas so toolbar reflow cannot shift the map.
- Keep the theme's Markdown reading-view heading colors. Tint a heading root's fill with its heading color and adjust the fill to maintain 4.5:1 contrast. Use the theme accent for roots without a heading level. Use each relation's shape as well as its color to identify it, with a target of 3:1 contrast for relation strokes.

## Regression tests

- After plugin changes, build with `node build.cjs`, install `main.js`, `styles.css`, and `manifest.json` into the local development vault's existing NotMindmap plugin directory, and reload the plugin so the user can try it. Do this independently of running tests.

- Add or update a regression test in the same change as a new feature, behavior change, or bug fix. For a bug fix, verify that the test fails before the fix when practical. Documentation-only changes need no behavioral tests.
- Use `tests/markdown.test.cjs` for parsing, serialization, and Markdown round trips. When a change affects existing note syntax or nearby content, include it in the fixture and verify that it survives.
- Use `tests/obsidian.js` for mind map interactions. Drive the same keyboard, pointer, or menu actions a user would take, and assert the resulting DOM or SVG state. If the action writes to the note, also check the saved Markdown. For example, a table column drag should move its header, alignment, and cells together. Folding a branch should hide weak links to its hidden nodes and keep its summary visible.
- Run the full suite when the user requests testing, before a push, or once at the end of a large change such as a cross-cutting refactor. Use the one-command build, install, and test workflow in [tests/README.md](tests/README.md). If Obsidian is unavailable, run `node test.cjs` and report that the Obsidian cases remain unverified.
