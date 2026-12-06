# NotMindmap development and testing

## Build from a checkout

Run `node test.cjs` from the repository root with Node.js 24. No package installation is needed. This builds `main.js`, checks its syntax, and runs the source-level Markdown tests without Obsidian. To build only, run `node build.cjs`. The build embeds the checked-in MIT-licensed easy-speech 2.4.0 distribution into `main.js` for system voice discovery.

## Set up a test vault

1. Create or open a test vault in Obsidian Desktop. Use the default `.obsidian` configuration folder.
2. Create `.obsidian/plugins/notmindmap/` in that vault and copy `main.js`, `manifest.json`, and `styles.css` from the repository into it.
3. In Obsidian, enable **NotMindmap** under **Settings → Community plugins**. Reopen Obsidian if it has not picked up the new plugin files. For a manual check, copy the repository's `Demo.md` into the vault and run **NotMindmap: Enter mind map mode** from the command palette.
4. Enable and register the Obsidian CLI in **Settings → General**. Verify that `obsidian help` works in your terminal.

## Run the full regression suite

Keep the test vault open and run this from the repository root. Substitute your vault's name and absolute path.

```sh
node test.cjs --install --vault "Test vault" --vault-path "/path/to/Test vault"
```

The command runs the build and source tests, verifies the open vault path, installs the generated JavaScript and stylesheet, reloads the plugin, and runs the UI suite. Omit `--install` to test matching files already installed in the vault. The UI suite uses a temporary tab and trashes its synthetic notes when it finishes.

UI tests assert DOM and SVG state, hit testing, and saved Markdown after synthetic click, keyboard, and drag events in the running app. Use the demo for manual checks of pointer feel and visual appearance.

The UI suite also checks touch pan, pinch, canceled gestures, node movement, and multi-selection. A phone-width fixture checks initial root placement, hit testing for the add buttons, sibling and child creation, editor visibility, double tap, and save on tap away. The full command then uses Obsidian's `dev:cdp` command to send browser-level taps, drags, and long presses and check menus, arrows, edits saved to Markdown, and reference preview resizing and dismissal. The test restores desktop emulation and removes its test note. Native iOS and Android behavior, including the system keyboard and image clipboard, needs device coverage.
