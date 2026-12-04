# NotMindmap

> NotMindmap is not mindmap but markdown!

Edit the same Obsidian note as Markdown or as a mind map on desktop and mobile. Every edit is saved in the original Markdown file.

![The same Obsidian note shown side by side as Markdown and as a NotMindmap mind map](assets/demo.png)

## Features

- Build, rearrange, and fold branches. Undo and redo edits as you organize the map.
- Focus on one branch or search the whole map, including folded nodes.
- Connect ideas with labeled arrows and summarize a branch or a selection of nodes.
- Edit and sort tables directly in the map. Save the sorted order to Markdown whenever you want.
- Use Markdown formatting and LaTeX in nodes. Paste and resize images in the map.

## Installation

Once listed, open **Settings → Community plugins → Browse**, search for **NotMindmap**, then select **Install** and **Enable**.

You can also copy `main.js`, `manifest.json`, and `styles.css` from the GitHub release into your vault's `.obsidian/plugins/notmindmap/` folder, then restart Obsidian and enable **NotMindmap**.

## Usage

Open a Markdown note (or copy [the demo note](Demo.md) into your vault), then run **NotMindmap: Open as mind map** from the command palette. Select **Markdown** in the toolbar to switch back.

On mobile, drag the canvas to pan and pinch to zoom. Press and hold a node or the canvas for actions. To draw an arrow, hold the starting node, choose **Add arrow to another node**, and tap the destination.

See [development and testing](tests/README.md) to build NotMindmap from a checkout and run its regression tests.

## Why I built it

AI can draft much of a document. I still want to stay in the loop when deciding how my ideas and experience fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it. When AI restructures a note in one pass, I can lose the landmarks I use to find my way back. This is how I like to work with NotMindmap. Use it however it fits your workflow.
