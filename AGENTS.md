# NotMindmap development

Keep this file focused on stable, distinctive product preferences. Record concrete behavior in source and regression tests, and operational instructions in tests/README.md. Consolidate repeated corrections into principles that guide future decisions.

## Purpose and priorities

NotMindmap helps people understand and organize documents by working through their logical structure. The author uses it daily. Preserve the experience of manually arranging, reading, and revisiting ideas.

Prioritize desktop and mobile experience and verification, then tables, summaries, labeled cross-links, Boundaries, images, Focus Reading, Focus Selection, node markers, and other features. Follow this order in the README. Keep feature descriptions short and centered on what each feature helps readers do. Put operating instructions in Usage or the in-app cheat sheet. Significant user-facing changes update the README in the same change.

## Markdown is the source of truth

- Store content and relationships in one ordinary Markdown note. Prefer native Obsidian syntax. Preserve headings, prose, lists, tables, code, and Callouts as meaningful source structures, with their content and order intact.
- Keep relationship metadata compact in frontmatter. Add block IDs when persisted references need them. Preserve existing IDs, unrelated properties, and compatible formats. Keep browsing state, camera state, and preview-only choices local to the view.
- A node editor may hold a draft until commit. Save through the shared Markdown path and render the saved result. Let Obsidian finish native attachment paste, then consume the resulting Markdown link through that same rendering path. Prefer integration through Obsidian and the final note content over third-party-specific dependencies.
- New nodes follow the surrounding source structure. Format changes must preserve representable hierarchy and nearby content. Make an automatic structural conversion apparent and offer a nearby, reversible correction that retains the user's typed content.

## Spatial meaning and visual restraint

- Aim for a quiet, minimal overall composition with carefully finished details. Give every visible control an immediate purpose. Frequent actions deserve accessible controls, and secondary actions belong in contextual menus. Reveal exceptional guidance when the user's action creates a meaningful decision.
- In responsive layouts, preserve recognizable icons and usable touch targets. Fit controls against the space actually available, showing more in priority order as space opens up. Verify intermediate widths for both wrapping and wasted room.
- Keep equivalent actions in the same relative position across content types and input modes, with consistent visual treatment and grouping. Keep shared actions anchored beside optional neighbors. When embedded content supplies its own controls or gestures, give each action and gesture one owner and verify the combined result.
- Place essential controls inside the usable mobile viewport, accounting for both system safe areas and host UI. Verify the rendered hit targets with nonzero insets, especially for overlays that cover the window.
- A control's position, direction, and grouping should explain what it affects. Place relationship actions toward the affected participant or shared relation. Use proximity to communicate ownership and cause. Choose placement from the operation's meaning before fitting it into available space.
- Attached controls should visibly belong to their object. Their silhouette, seams, border continuity, and subtle theme tint should express that attachment. Keep them compact and outside layout flow. Use established interaction shapes when they convey the intended relationship.
- Prefer recognizable small symbols, precise tooltips, and clear selected states. Show the current value where the user chooses a replacement. Use one explanation per target. Edit visual elements through those elements, reusing the same choices across direct and menu entry points.
- Derive colors and typography from the current Obsidian theme. Preserve reading-view heading styles and readable contrast. Distinguish functions through shape as well as theme-aware color.
- Motion should help users follow a change, its destination, or their route through the document. Keep it restrained and respect reduced motion. Focus effects preserve the underlying document's normal styling.

## Structure, context, and interaction

- Use a right-facing logical tree with fixed spacing by relationship. Ancestors and siblings establish the main visual hierarchy. Cross-links and Boundaries follow the tree as overlays. Preserve node positions when adding or editing them.
- Preserve the reader's visual context through edits, deletion, view switching, and navigation. Keep a surviving object's own prior position when an anchor disappears. Move the camera when needed to reveal a meaningful target or recover an offscreen map. Manual panning remains free.
- Keep the active object and its controls reachable above neighboring decorations, while honoring explicit relationship layering modes. Interpret commands against the actual selection, including the meaning of folded descendants.
- Keep equivalent editing consistent across nodes and relationships, with direct in-map editing and reversible operations. Grouped context commands use native right-arrow submenus on desktop and tap navigation on mobile. Marker grids and toolbar popovers open by click. Menus and drafts belong to their view and close with their context.
- Desktop and mobile share logical operations. Design their input paths deliberately, including touch gesture conflicts, keyboard visibility, hit targets, and saving text before a toolbar insertion. Every map viewport owns its linked-note preview and browsing state.

## Verification and documentation

- Add regression coverage with behavior changes. Assert structure, saved Markdown, DOM/SVG state, and realistic event order. Use visual inspection for appearance and motion. Report browser touch and physical-device verification separately.
- After code changes, always build, install into the local development vault, and reload for hands-on use. Run the full suite when requested, before push, or at the end of a large change. Follow tests/README.md for commands and setup. Automatically test, commit, push, and publish a GitHub Release for changes worth shipping, including fixes ready for mobile retesting. Group related changes into one release. Honor any explicit request to hold a change for hands-on feedback.
- Give a standalone GIF to a feature whose useful behavior warrants it. Combine minor demonstrations when that improves clarity, and describe small refinements in prose. For this update, Node markers gets its own GIF. Preserve other existing clips. Use self-explanatory public examples and a pace that lets readers follow and understand the result.
