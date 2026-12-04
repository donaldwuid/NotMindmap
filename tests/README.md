# PureMarkMap development and testing

## Build from a checkout

Run `node test.cjs` from the repository root with Node.js 24. No package installation is needed. This builds `main.js`, checks its syntax, and runs the source-level Markdown tests without Obsidian. To build only, run `node build.cjs`.

## Set up a test vault

1. Create or open a test vault in Obsidian Desktop. Use the default `.obsidian` configuration folder.
2. Create `.obsidian/plugins/pure-mark-map/` in that vault and copy `main.js`, `manifest.json`, and `styles.css` from the repository into it.
3. In Obsidian, enable **PureMarkMap** under **Settings → Community plugins**. Reopen Obsidian if it has not picked up the new plugin files. For a manual check, copy the repository's `Demo.md` into the vault and run **PureMarkMap: Open as mind map** from the command palette.
4. Enable and register the Obsidian CLI in **Settings → General**. Verify that `obsidian help` works in your terminal.

## Run the full regression suite

Keep the test vault open, close any **Mind map reference** pane, and run this from the repository root after changes to plugin behavior and before a release. Substitute your vault's name and absolute path.

```sh
node test.cjs --install --vault "Test vault" --vault-path "/path/to/Test vault"
```

The command runs the build and source tests, verifies the open vault path, installs the generated JavaScript and stylesheet, reloads the plugin, and runs the UI suite. Omit `--install` to test matching files already installed in the vault. The UI suite uses a temporary tab and trashes its synthetic notes when it finishes.

UI tests assert DOM and SVG state, hit testing, and saved Markdown after synthetic click, keyboard, and drag events in the running app. Use the demo for manual checks of pointer feel and visual appearance.

The full command also runs touch regressions for pan, pinch, canceled gestures, node movement, and multi-selection. It uses Obsidian's `dev:cdp` command to send browser-level taps and long presses in a phone-sized viewport and checks menu activation, selection, arrow creation, and edits saved to Markdown. The test restores desktop emulation and removes its test note. Native iOS and Android behavior, including the system keyboard and image clipboard, needs device coverage.
