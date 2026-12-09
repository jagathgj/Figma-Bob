---
name: figma-bob-canvas
description: Use whenever the user wants to draw, create, edit, move, delete or restyle anything in a Figma file through the figma-bob tools (figma_canvas_*), or post comments or write variables. Keeps existing artwork safe - reads the page first, picks empty space, touches only what it created.
---

# Editing Figma safely with figma-bob

The figma-bob canvas tools write straight into the designer's open file, and Figma has no undo for tool calls. A new top-level layer with no `x`/`y` lands at 0,0, on top of whatever is already there. Follow these rules for every canvas change.

## 1. Check the connection
Call `figma_bridge_status`. If `pluginConnected` is false, stop and tell the user to run the Figma for Bob plugin in Figma desktop and keep its window open. If `tokenConfigured` is false and the task needs REST tools, tell them to run "Figma for Bob: Set Access Token".

## 2. Look before you write
Do this before the first create, move, update or delete.
- Call `figma_canvas_get_selection`. If the user said "this", "selected" or "it", they mean the selection. Do not guess another node.
- List what is already on the page with `figma_canvas_call_method`, `method: "currentPage.children.slice"`, `args: []`. Each item has `id`, `name`, `type`, `x`, `y`, `width`, `height`.
- Keep this list. You compare against it at the end.
- Do not use `currentPage.findChildren` or `findAll`; they need a callback that cannot be sent. To find frames by type use `currentPage.findAllWithCriteria` with `args: [{"types": ["FRAME"]}]`.

## 3. Choose empty space for new top-level layers
- Never create a top-level frame, shape or text without `x` and `y`, and never place one at 0,0 unless the page is empty.
- Put it to the right of everything: `x = max(x + width) of existing layers + 100`, and `y` equal to the top of the row (the smallest `y` of the existing layers, or 0).
- If the user named a place ("below the duck", "next to the logo"), use that, and still check the area is free.
- To work inside an existing frame, the user must have asked for it or selected it. Use its `id` as `parentId`.

## 4. Build inside one named frame
- Create one frame first with a clear name, for example "Cute Puppy", and note its `id`.
- Pass that `id` as `parentId` for every child, and give each child a descriptive name ("Ear left", not "Ellipse 12"). Child `x`/`y` are relative to the frame.
- Note the `id` of everything you create. You may later edit, move or delete only those nodes.

## 5. Do not touch what you did not make
- Do not update, move, restyle, reparent, group, clone into or delete a node that was already in the file, unless the user explicitly asked for that change on that node.
- Do not switch pages or change `figma.currentPage`.
- Ask first, with `ask_followup_question`, before any destructive or visible-to-others action unless the user's request already named it:
  - `figma_canvas_delete_node` on a node you did not create
  - `figma_canvas_call_method` with `remove`, `delete`, `flatten`, `detachInstance` or similar
  - `figma_canvas_set_properties` or `figma_canvas_update_node` on existing nodes
  - `figma_post_comment`, `figma_delete_comment`, `figma_write_variables`, `figma_create_dev_resource` and `figma_delete_dev_resource` (these are visible to teammates)

## 6. Verify and report
- Call `figma_canvas_get_node` on your frame with `depth: 1` and check the child count and size.
- Call `currentPage.children.slice` again. Every layer from step 2 must still have the same `id`, `x`, `y`, `width` and `height`. If one changed, fix it by moving only your own nodes, then tell the user what happened.
- If a screenshot tool is available (for example `get_screenshot` from figma-mcp), look at the result. `figma_canvas_export_node` returns base64 text, which you cannot view.
- Tell the user the name and `id` of what you created and where it is on the page.

## If you made a mistake
Say so plainly. Repair it using only nodes you created, for example move your frame to free space. Do not "fix" existing artwork unless the user asks.
