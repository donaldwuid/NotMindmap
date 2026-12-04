# PureMarkMap regression tests

Run the full regression suite after changes to plugin behavior and before a release. It reports pass or fail as text.

```sh
node test.cjs --install --vault "Test vault" --vault-path "/path/to/Test vault"
```

Open the development vault in Obsidian desktop with the Obsidian CLI on your PATH and PureMarkMap already installed and enabled. Close any open **Mind map reference** pane. The command builds and checks the plugin, runs the source tests, verifies the open vault path, installs the JavaScript and stylesheet, reloads the plugin, and runs the UI suite. Omit `--install` to test matching files already installed in the vault. The UI suite uses a temporary tab and trashes its synthetic notes when it finishes.

Run `node test.cjs` for the build check and source-level Markdown tests without Obsidian. The full command adds DOM and SVG assertions, hit testing, and synthetic click, keyboard, and drag events in the running app. It also checks the saved Markdown. Physical pointer behavior and visual appearance are outside this suite.
