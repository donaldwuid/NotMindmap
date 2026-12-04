# PureMarkMap development

## Regression tests

- Add or update a regression test in the same change as a new feature, behavior change, or bug fix. For a bug fix, verify that the test fails before the fix when practical. Documentation-only changes need no behavioral tests.
- Use `tests/markdown.test.cjs` for parsing, serialization, and Markdown round trips. When a change affects existing note syntax or nearby content, include it in the fixture and verify that it survives.
- Use `tests/obsidian.js` for mind map interactions. Drive the same keyboard, pointer, or menu actions a user would take, and assert the resulting DOM or SVG state. If the action writes to the note, also check the saved Markdown. For example, a table column drag should move its header, alignment, and cells together. Folding a branch should hide weak links to its hidden nodes and keep its summary visible.
- Run the full suite after changes to plugin behavior and before releases. Use the one-command build, install, and test workflow in [tests/README.md](tests/README.md). If Obsidian is unavailable, run `node test.cjs` and report that the Obsidian cases remain unverified.
