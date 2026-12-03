# PureMarkMap

Edit an Obsidian note as a mind map. The Markdown file holds the entire map. Lists and headings define the tree, and block IDs and frontmatter record arrows and summaries. You can switch views and keep editing the same note.

![PureMarkMap in Obsidian showing the demo note with a dashed arrow, a branch summary, editable tables, LaTeX, and an image node](assets/demo.jpg)

## Why I built it

AI can draft much of a document. I still want to stay in the loop when deciding how my ideas and experience fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it. When AI restructures a note in one pass, I can lose the landmarks I use to find my way back. This is how I like to work with PureMarkMap. Use it however it fits your workflow.

## Try it

1. Open [Demo.md](Demo.md) in your vault.
2. Run **PureMarkMap: Open as mind map** from the command palette. Use **Markdown** in the toolbar to switch back.
3. Select a node and press **Tab** for a child, **Enter** for a sibling below, or **Shift+Enter** for a sibling above. Double-click or press **F2** to edit. During editing, **Ctrl+Enter** or **Shift+Enter** inserts a line break.

- Click empty canvas space to finish editing and save the node. Press **Delete** on a selected node or use its context menu to delete it and its descendants.
- Drag a node to change its place in the tree. Right-click a node to collapse its branch or summarize it. Left-drag on the canvas to select multiple nodes, then right-click a selected node to summarize them.
- Use **Add arrow to another node** in the node menu. Hover a dashed arrow to highlight its endpoints. Click to select it, then press **Delete** to remove it.
- Use **Insert table** in the node menu. Double-click cells to edit and use the column sort buttons to sort the view. Use **Apply sort to Markdown** to save the order.
- Nodes render Markdown, LaTeX, and image embeds. Paste an image while editing a node to use Obsidian's attachment workflow. Hover the image and drag its lower-right handle to resize it. The new width is saved in the Markdown embed.
- Right-drag the canvas to pan. Scroll to move vertically or use **Ctrl+scroll** to zoom. The canvas menu can recenter the view and show or hide arrows.

## Install manually

Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/donaldwuid/PureMarkMap/releases/latest). Copy them into `.obsidian/plugins/pure-mark-map/` inside your vault, then reload Obsidian and enable **PureMarkMap** under **Community plugins**. PureMarkMap targets Obsidian desktop.

## Build

Run `node build.cjs` to generate `main.js` from `markdown.js` and `view.js`. The build has no package dependencies.

## License

[MIT](LICENSE)
