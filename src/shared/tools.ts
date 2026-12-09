import { z } from "zod/v4";

/** Services the extension host injects into tool implementations. */
export interface ToolDeps {
  rest(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    options?: { query?: Record<string, string | number | undefined>; body?: unknown }
  ): Promise<unknown>;
  canvas(command: string, params?: Record<string, unknown>): Promise<unknown>;
  status(): unknown;
}

export interface ToolDef {
  name: string;
  description: string;
  /** Read-only tools can be auto-approved in Bob. */
  readOnly: boolean;
  inputSchema: z.ZodObject<z.ZodRawShape>;
  /** Validates `args` against the schema, then runs the tool. */
  execute(args: unknown, deps: ToolDeps): Promise<unknown>;
}

function defineTool<S extends z.ZodObject<z.ZodRawShape>>(
  name: string,
  description: string,
  readOnly: boolean,
  inputSchema: S,
  run: (args: z.infer<S>, deps: ToolDeps) => Promise<unknown>
): ToolDef {
  return {
    name,
    description,
    readOnly,
    inputSchema,
    execute: (args, deps) => run(inputSchema.parse(args ?? {}), deps),
  };
}

const fileKey = z.string().min(1).describe("Figma file key (the segment after /design/ in the file URL)");
const nodeId = z.string().min(1).describe('Node id, e.g. "12:34"');
const color = z
  .string()
  .regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Use #RRGGBB or #RRGGBBAA")
  .describe("Hex colour, #RRGGBB or #RRGGBBAA");
const enc = encodeURIComponent;

/** Accepts a Figma URL or a bare id and returns the id that follows `/<segment>/` (e.g. "project", "team"). */
function idFromUrl(value: string, segment: string): string {
  const match = new RegExp(`/${segment}/(\\d+)`).exec(value);
  return match?.[1] ?? value.trim();
}

// ---------------------------------------------------------------------------
// REST API tools
// ---------------------------------------------------------------------------

const restTools: ToolDef[] = [
  defineTool(
    "figma_get_file",
    "Read a Figma file's document tree via the REST API. Use depth to limit size.",
    true,
    z.object({
      fileKey,
      depth: z.number().int().min(1).max(10).optional().describe("Tree depth to return (default 2)"),
    }),
    ({ fileKey, depth }, d) => d.rest("GET", `/v1/files/${enc(fileKey)}`, { query: { depth: depth ?? 2 } })
  ),
  defineTool(
    "figma_get_nodes",
    "Read specific nodes of a Figma file via the REST API.",
    true,
    z.object({
      fileKey,
      ids: z.array(z.string().min(1)).min(1).max(50).describe('Node ids, e.g. ["1:2","3:4"]'),
      depth: z.number().int().min(1).max(10).optional(),
    }),
    ({ fileKey, ids, depth }, d) =>
      d.rest("GET", `/v1/files/${enc(fileKey)}/nodes`, { query: { ids: ids.join(","), depth } })
  ),
  defineTool(
    "figma_render_images",
    "Render nodes to image URLs (png, jpg, svg or pdf) via the REST API.",
    true,
    z.object({
      fileKey,
      ids: z.array(z.string().min(1)).min(1).max(50),
      format: z.enum(["png", "jpg", "svg", "pdf"]).optional(),
      scale: z.number().min(0.01).max(4).optional(),
    }),
    ({ fileKey, ids, format, scale }, d) =>
      d.rest("GET", `/v1/images/${enc(fileKey)}`, { query: { ids: ids.join(","), format, scale } })
  ),
  defineTool(
    "figma_list_comments",
    "List comments on a Figma file.",
    true,
    z.object({ fileKey }),
    ({ fileKey }, d) => d.rest("GET", `/v1/files/${enc(fileKey)}/comments`)
  ),
  defineTool(
    "figma_post_comment",
    "Post a comment on a Figma file. Provide nodeId (and optional x/y offset) to pin it to a node, or replyToCommentId to reply.",
    false,
    z.object({
      fileKey,
      message: z.string().min(1).max(10_000),
      nodeId: nodeId.optional(),
      x: z.number().optional().describe("X offset within the node (default 0)"),
      y: z.number().optional().describe("Y offset within the node (default 0)"),
      replyToCommentId: z.string().optional(),
    }),
    ({ fileKey, message, nodeId, x, y, replyToCommentId }, d) => {
      const body: Record<string, unknown> = { message };
      if (replyToCommentId) body.comment_id = replyToCommentId;
      else if (nodeId) body.client_meta = { node_id: nodeId, node_offset: { x: x ?? 0, y: y ?? 0 } };
      return d.rest("POST", `/v1/files/${enc(fileKey)}/comments`, { body });
    }
  ),
  defineTool(
    "figma_delete_comment",
    "Delete a comment (only comments authored by the token owner can be deleted).",
    false,
    z.object({ fileKey, commentId: z.string().min(1) }),
    ({ fileKey, commentId }, d) => d.rest("DELETE", `/v1/files/${enc(fileKey)}/comments/${enc(commentId)}`)
  ),
  defineTool(
    "figma_get_local_variables",
    "Read local variables and collections of a file (REST API, requires file_variables:read scope).",
    true,
    z.object({ fileKey }),
    ({ fileKey }, d) => d.rest("GET", `/v1/files/${enc(fileKey)}/variables/local`)
  ),
  defineTool(
    "figma_write_variables",
    "Create, update or delete variables/collections/modes in bulk (REST API; Enterprise plan and file_variables:write scope). " +
      "Each array follows the Figma POST /v1/files/:key/variables body format, with action CREATE/UPDATE/DELETE and temporary ids for new items.",
    false,
    z.object({
      fileKey,
      variableCollections: z.array(z.record(z.string(), z.unknown())).optional(),
      variableModes: z.array(z.record(z.string(), z.unknown())).optional(),
      variables: z.array(z.record(z.string(), z.unknown())).optional(),
      variableModeValues: z.array(z.record(z.string(), z.unknown())).optional(),
    }),
    ({ fileKey, ...body }, d) => d.rest("POST", `/v1/files/${enc(fileKey)}/variables`, { body })
  ),
  defineTool(
    "figma_list_dev_resources",
    "List Dev Mode resources (links) attached to nodes in a file.",
    true,
    z.object({ fileKey, nodeIds: z.array(z.string()).optional() }),
    ({ fileKey, nodeIds }, d) =>
      d.rest("GET", `/v1/files/${enc(fileKey)}/dev_resources`, { query: { node_ids: nodeIds?.join(",") } })
  ),
  defineTool(
    "figma_create_dev_resource",
    "Attach a Dev Mode resource link (e.g. code or docs URL) to a node.",
    false,
    z.object({ fileKey, nodeId, name: z.string().min(1), url: z.url().describe("https URL of the resource") }),
    ({ fileKey, nodeId, name, url }, d) =>
      d.rest("POST", "/v1/dev_resources", {
        body: { dev_resources: [{ file_key: fileKey, node_id: nodeId, name, url }] },
      })
  ),
  defineTool(
    "figma_delete_dev_resource",
    "Delete a Dev Mode resource from a file.",
    false,
    z.object({ fileKey, devResourceId: z.string().min(1) }),
    ({ fileKey, devResourceId }, d) =>
      d.rest("DELETE", `/v1/files/${enc(fileKey)}/dev_resources/${enc(devResourceId)}`)
  ),
  defineTool(
    "figma_get_file_components",
    "List the published components and component sets of a library file (REST API, requires library_content:read scope). Use a main file key, not a branch key.",
    true,
    z.object({ fileKey }),
    async ({ fileKey }, d) => {
      const [components, componentSets] = await Promise.all([
        d.rest("GET", `/v1/files/${enc(fileKey)}/components`),
        d.rest("GET", `/v1/files/${enc(fileKey)}/component_sets`),
      ]);
      return { components, componentSets };
    }
  ),
  defineTool(
    "figma_get_file_styles",
    "List the published styles (colour, text, effect, grid) of a library file (REST API, requires library_content:read scope). Use a main file key, not a branch key.",
    true,
    z.object({ fileKey }),
    ({ fileKey }, d) => d.rest("GET", `/v1/files/${enc(fileKey)}/styles`)
  ),
  defineTool(
    "figma_get_file_versions",
    "List the version history of a file (REST API, requires file_versions:read scope).",
    true,
    z.object({ fileKey }),
    ({ fileKey }, d) => d.rest("GET", `/v1/files/${enc(fileKey)}/versions`)
  ),
  defineTool(
    "figma_list_folder_files",
    "List the files in a Figma folder (project). Accepts a folder URL (figma.com/files/.../project/123/...) or the folder id (REST API, requires folders:read scope).",
    true,
    z.object({ folder: z.string().min(1).describe("Folder URL or folder id") }),
    ({ folder }, d) => d.rest("GET", `/v2/folders/${enc(idFromUrl(folder, "project"))}/files`)
  ),
  defineTool(
    "figma_list_team_library",
    "List the published components, component sets or styles of a team library. Accepts a team URL (figma.com/files/.../team/123/...) or the team id (REST API, requires team_library_content:read scope). Paginated: pass the `after` cursor from the previous response to get the next page.",
    true,
    z.object({
      team: z.string().min(1).describe("Team URL or team id"),
      kind: z.enum(["components", "component_sets", "styles"]),
      pageSize: z.number().int().min(1).max(1000).optional().describe("Items per page (default 30)"),
      after: z.number().int().optional().describe("Cursor from the previous response"),
    }),
    ({ team, kind, pageSize, after }, d) =>
      d.rest("GET", `/v1/teams/${enc(idFromUrl(team, "team"))}/${kind}`, {
        query: { page_size: pageSize, after },
      })
  ),
];

// ---------------------------------------------------------------------------
// Canvas tools (Figma plugin bridge)
// ---------------------------------------------------------------------------

const layoutProps = {
  layoutMode: z.enum(["NONE", "HORIZONTAL", "VERTICAL"]).optional().describe("Auto layout direction (frames)"),
  itemSpacing: z.number().min(0).optional(),
  paddingTop: z.number().min(0).optional(),
  paddingRight: z.number().min(0).optional(),
  paddingBottom: z.number().min(0).optional(),
  paddingLeft: z.number().min(0).optional(),
  primaryAxisAlignItems: z.enum(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"]).optional(),
  counterAxisAlignItems: z.enum(["MIN", "CENTER", "MAX"]).optional(),
};

const shapeProps = {
  name: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  fill: color.optional().describe("Solid fill colour"),
  stroke: color.optional(),
  strokeWeight: z.number().min(0).optional(),
  cornerRadius: z.number().min(0).optional(),
  opacity: z.number().min(0).max(1).optional(),
};

const textProps = {
  characters: z.string().optional().describe("Text content"),
  fontSize: z.number().positive().optional(),
  fontFamily: z.string().optional().describe('Default "Inter"'),
  fontStyle: z.string().optional().describe('Default "Regular", e.g. "Bold", "Medium"'),
  textColor: color.optional(),
  textAlign: z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]).optional(),
};

const parentId = nodeId.optional().describe("Parent node id; defaults to the current page");

const canvasTools: ToolDef[] = [
  defineTool(
    "figma_bridge_status",
    "Check whether a Figma access token is configured and whether the Figma canvas plugin is connected (required for the figma_canvas_* tools), and which file/page is open.",
    true,
    z.object({}),
    async (_args, d) => d.status()
  ),
  defineTool(
    "figma_canvas_get_selection",
    "Return the nodes currently selected in Figma (id, name, type, size, position).",
    true,
    z.object({}),
    (_args, d) => d.canvas("get_selection")
  ),
  defineTool(
    "figma_canvas_get_node",
    "Read a node from the open Figma file through the plugin, including children up to depth.",
    true,
    z.object({ nodeId, depth: z.number().int().min(0).max(6).optional().describe("Child depth (default 1)") }),
    ({ nodeId, depth }, d) => d.canvas("get_node", { nodeId, depth: depth ?? 1 })
  ),
  defineTool(
    "figma_canvas_create_frame",
    "Create a frame (optionally with auto layout) in the open Figma file.",
    false,
    z.object({ parentId, ...shapeProps, ...layoutProps }),
    (p, d) => d.canvas("create_node", { type: "FRAME", ...p })
  ),
  defineTool(
    "figma_canvas_create_rectangle",
    "Create a rectangle in the open Figma file.",
    false,
    z.object({ parentId, ...shapeProps }),
    (p, d) => d.canvas("create_node", { type: "RECTANGLE", ...p })
  ),
  defineTool(
    "figma_canvas_create_ellipse",
    "Create an ellipse in the open Figma file.",
    false,
    z.object({ parentId, ...shapeProps }),
    (p, d) => d.canvas("create_node", { type: "ELLIPSE", ...p })
  ),
  defineTool(
    "figma_canvas_create_text",
    "Create a text node in the open Figma file.",
    false,
    z.object({
      parentId,
      name: shapeProps.name,
      x: shapeProps.x,
      y: shapeProps.y,
      opacity: shapeProps.opacity,
      ...textProps,
      characters: z.string().describe("Text content"),
    }),
    (p, d) => d.canvas("create_node", { type: "TEXT", ...p })
  ),
  defineTool(
    "figma_canvas_update_node",
    "Update properties of an existing node (geometry, fills, strokes, auto layout, text, visibility, lock). Only the provided properties change.",
    false,
    z.object({
      nodeId,
      ...shapeProps,
      ...layoutProps,
      ...textProps,
      visible: z.boolean().optional(),
      locked: z.boolean().optional(),
      parentId: nodeId.optional().describe("Reparent the node into this parent"),
    }),
    (p, d) => d.canvas("update_node", p)
  ),
  defineTool(
    "figma_canvas_clone_node",
    "Duplicate a node. The clone is placed next to the original unless parentId is given.",
    false,
    z.object({ nodeId, parentId }),
    (p, d) => d.canvas("clone_node", p)
  ),
  defineTool(
    "figma_canvas_create_any",
    "Create ANY Figma node type: FRAME, RECTANGLE, ELLIPSE, TEXT, LINE, POLYGON, STAR, VECTOR, SECTION, COMPONENT, SLICE, SHAPE_WITH_TEXT, CONNECTOR, TABLE. " +
      "Also GROUP (nodeIds), boolean operations (type BOOLEAN_OPERATION + operation UNION/SUBTRACT/INTERSECT/EXCLUDE + nodeIds), INSTANCE (componentId) and COMPONENT_SET (nodeIds of components). " +
      "`props` accepts ANY Figma node property by its plugin API name (fills, strokes, effects, rotation, gradientTransform, vectorPaths, cornerRadius, topLeftRadius, constraints, clipsContent, blendMode, layoutMode, characters, fontSize, fontName, textAutoResize, ...). " +
      'Colours inside fills/strokes/effects may be "#RRGGBB[AA]" hex strings, e.g. fills:[{"type":"GRADIENT_LINEAR","gradientStops":[{"position":0,"color":"#FFE45E"},{"position":1,"color":"#D69500"}]}] or effects:[{"type":"DROP_SHADOW","color":"#00000040","offset":{"x":0,"y":8},"radius":16,"visible":true,"blendMode":"NORMAL"}].',
    false,
    z.object({
      type: z.string().min(1).describe("Node type, e.g. FRAME, VECTOR, STAR, GROUP, BOOLEAN_OPERATION, INSTANCE"),
      parentId,
      props: z.record(z.string(), z.unknown()).optional().describe("Any Figma node properties to assign"),
      nodeIds: z.array(nodeId).optional().describe("Nodes to group / combine"),
      operation: z.enum(["UNION", "SUBTRACT", "INTERSECT", "EXCLUDE"]).optional().describe("Boolean operation"),
      componentId: nodeId.optional().describe("Component to instantiate (type INSTANCE)"),
    }),
    (p, d) => d.canvas("create_any", p)
  ),
  defineTool(
    "figma_canvas_set_properties",
    "Set ANY Figma node properties on an existing node (same `props` rules as figma_canvas_create_any: gradients, effects, rotation, vectorPaths, constraints, blend modes, text styles, auto layout, component properties, ...).",
    false,
    z.object({
      nodeId,
      parentId: nodeId.optional().describe("Reparent the node into this parent"),
      props: z.record(z.string(), z.unknown()).describe("Properties to assign"),
    }),
    (p, d) => d.canvas("set_properties", p)
  ),
  defineTool(
    "figma_canvas_get_properties",
    "Read ANY properties of a node (fills, effects, strokes, vectorPaths, rotation, text styling, ...). Omit `properties` to read all of them.",
    true,
    z.object({ nodeId, properties: z.array(z.string()).optional().describe("Property names to read") }),
    (p, d) => d.canvas("get_properties", p)
  ),
  defineTool(
    "figma_canvas_call_method",
    "Call ANY method on a node, or on the global `figma` object when nodeId is omitted (e.g. figma.createPage, figma.group, node.flatten, node.setPluginData, figma.viewport.scrollAndZoomIntoView, figma.variables.createVariable, figma.createImage). " +
      'Pass nodes as arguments with {"$node":"id"}.',
    false,
    z.object({
      nodeId: nodeId.optional().describe("Target node; omit to call a method on `figma`"),
      method: z.string().min(1).describe('Method name or dotted path on the target, e.g. "flatten", "createPage" or "variables.createVariableCollection"'),
      args: z.array(z.unknown()).optional().describe('Arguments; use {"$node":"1:2"} to pass a node'),
    }),
    (p, d) => d.canvas("call_method", p)
  ),
  defineTool(
    "figma_canvas_export_node",
    "Export a node as PNG, JPG, SVG or PDF through the plugin. Returns base64.",
    true,
    z.object({
      nodeId,
      format: z.enum(["PNG", "JPG", "SVG", "PDF"]).optional(),
      scale: z.number().positive().max(4).optional(),
    }),
    (p, d) => d.canvas("export_node", p)
  ),
  defineTool(
    "figma_canvas_delete_node",
    "Delete a node from the open Figma file. Can be undone in Figma with Cmd/Ctrl+Z.",
    false,
    z.object({ nodeId }),
    (p, d) => d.canvas("delete_node", p)
  ),
];

export const tools: ToolDef[] = [...restTools, ...canvasTools];

/** Serialize a result for an MCP text response, truncating very large payloads. */
export function toText(data: unknown, maxChars = 200_000): string {
  const text = JSON.stringify(data, null, 2) ?? "null";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars; narrow the request with ids/depth]`;
}
