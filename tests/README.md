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

## Maintaining regression coverage

The interaction suite runs once with NotMindmap in English. Set the plugin language to English and reload before running it if the host is in another language. The source suite checks translation coverage and interpolation for every locale. For localization changes, also check the actual toolbar, menus, and preview layout at phone width.

Add or update a case with each behavior change. Parsing, serialization, metadata compatibility, and Markdown round trips belong in `tests/markdown.test.cjs`. Map interactions belong in `tests/obsidian.js`, using normal keyboard, pointer, menu, and toolbar entry points. Check saved Markdown when an operation writes the note. Keep nearby rich Markdown elements in fixtures to catch structural regressions.

For mobile insertion, exercise pointer down, editor blur, and click in their actual order. Verify both the committed text and the new node's placement. Use phone-width integration and browser touch events for automated coverage, and state separately whether physical-device behavior was verified. Visual polish and motion also need inspection of the rendered result.

After code changes, build, copy `main.js`, `styles.css`, and `manifest.json` into the development vault, and reload the plugin even when tests are deferred. Run the complete suite when requested, before push, or once at the end of a large change. If Obsidian is unavailable, run the source suite and report the UI cases as pending.

## Record README images

Use a dedicated Obsidian Desktop vault containing only the public examples in `demo/`. Build with `node build.cjs`, install the three plugin files in that vault, then enable NotMindmap. Open the vault in Obsidian with the command-line flag `--remote-debugging-port=19387`. Use a separate Electron profile (`--user-data-dir`) if your regular Obsidian instance is already running. Close setup dialogs before recording. The recorder connects through loopback and checks the vault path before making changes. It creates and removes its own temporary notes.

Run with Node.js 22 or newer and FFmpeg on your PATH. The hero image requires the local Smiley Sans OTF file.

```sh
node demo/record.cjs summaries tables --vault-path "/path/to/NotMindmap Demo"
node demo/record.cjs hero --vault-path "/path/to/NotMindmap Demo" --font "/path/to/SmileySans-Oblique.otf"
```

Omit the scene names to regenerate all GIFs and the hero. The GIFs use Obsidian's dark theme and run at 10 fps. Each scene sets its own duration, usually three to five seconds, to give its actions and result enough reading time. The Markdown fixtures under `demo/` and the actions in `demo/scenes.js` define the clips. The light-theme hero combines the actual Markdown and mind map views with the NotMindmap entry from the Obsidian note menu using `demo/hero.html`.

At release time, add `--commit` to regenerate and make a local commit containing only those image files. Start with the selected image files clean and an empty Git index. A failed recording leaves the tracked images as they were. The command does not push.
