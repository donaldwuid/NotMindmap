# NotMindmap

> NotMindmap is not mindmap but markdown!

Edit your Obsidian notes as mind maps on desktop and mobile. Switch between Markdown and the map as you work. Both views save every edit to the same Markdown file.

![The same Obsidian note shown side by side as Markdown and as a NotMindmap mind map](assets/demo.png)

## Features

- **Desktop and mobile.** Build and rearrange branches with keyboard shortcuts and drag-and-drop on desktop. On mobile, pan and zoom with touch gestures and open editing actions with a long press.
- **Editable tables.** Edit cells in the map and drag rows or columns to reorder them. Preview a sort in the map and save the sorted order to Markdown when you want.
- **Summaries.** Add an editable summary to a branch or a selection of nodes. A branch summary stays visible when the branch is folded.
- **Labeled cross-links.** Draw arrows between related nodes while keeping each node in its place in the outline.
- **Tools for larger maps.** Fold branches, focus on a single branch, or search across the map, including folded nodes. Undo and redo edits as you organize.
- **Rich node content.** Use Markdown formatting and LaTeX, and paste and resize images in the map.

## Installation

Once listed, open **Settings → Community plugins → Browse**, search for **NotMindmap**, then select **Install** and **Enable**.

You can also copy `main.js`, `manifest.json`, and `styles.css` from the GitHub release into your vault's `.obsidian/plugins/notmindmap/` folder, then restart Obsidian and enable **NotMindmap**.

## Usage

Open a Markdown note (or copy [the demo note](Demo.md) into your vault), then run **NotMindmap: Open as mind map** from the command palette. Select **Markdown** in the toolbar to switch back.

On mobile, drag the canvas to pan and pinch to zoom. Press and hold a node or the canvas for actions. To draw an arrow, hold the starting node, choose **Add arrow to another node**, and tap the destination.

See [development and testing](tests/README.md) to build NotMindmap from a checkout and run its regression tests.

## Why I built it

AI can help draft a document. I still want to decide how the ideas fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it.

I use NotMindmap regularly to organize my own project notes and ideas. That everyday use drives what I keep refining, from the feel of dragging a branch to how easily I can pick up where I left off after switching views.
