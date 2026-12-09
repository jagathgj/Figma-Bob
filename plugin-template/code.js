// Bob Figma Bridge - plugin sandbox. Executes commands sent by the MCP server.
figma.showUI(__html__, { width: 260, height: 70 });

function hello() {
  figma.ui.postMessage({
    type: "hello",
    info: { fileName: figma.root.name, page: figma.currentPage.name, editorType: figma.editorType },
  });
}

function hexToPaint(hex) {
  const h = hex.replace("#", "");
  const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  const paint = { type: "SOLID", color: { r: n(0), g: n(2), b: n(4) } };
  if (h.length === 8) paint.opacity = n(6);
  return paint;
}

function summarize(node, depth) {
  const out = { id: node.id, name: node.name, type: node.type };
  if ("x" in node) Object.assign(out, { x: node.x, y: node.y });
  if ("width" in node) Object.assign(out, { width: node.width, height: node.height });
  if ("visible" in node) out.visible = node.visible;
  if (node.type === "TEXT") out.characters = node.characters;
  if ("layoutMode" in node && node.layoutMode !== "NONE") out.layoutMode = node.layoutMode;
  if ("children" in node) {
    out.childCount = node.children.length;
    if (depth > 0) out.children = node.children.map((c) => summarize(c, depth - 1));
  }
  return out;
}

async function getParent(parentId) {
  if (!parentId) return figma.currentPage;
  const parent = await figma.getNodeByIdAsync(parentId);
  if (!parent || !("appendChild" in parent)) throw new Error("Parent " + parentId + " not found or cannot contain children");
  return parent;
}

async function getNode(nodeId) {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) throw new Error("Node " + nodeId + " not found");
  return node;
}

async function applyProps(node, p) {
  if (p.name !== undefined) node.name = p.name;
  if (p.x !== undefined) node.x = p.x;
  if (p.y !== undefined) node.y = p.y;
  if (p.width !== undefined || p.height !== undefined) {
    node.resize(p.width !== undefined ? p.width : node.width, p.height !== undefined ? p.height : node.height);
  }
  if (p.opacity !== undefined) node.opacity = p.opacity;
  if (p.visible !== undefined) node.visible = p.visible;
  if (p.locked !== undefined) node.locked = p.locked;
  if (p.cornerRadius !== undefined && "cornerRadius" in node) node.cornerRadius = p.cornerRadius;
  if (p.stroke !== undefined && "strokes" in node) node.strokes = [hexToPaint(p.stroke)];
  if (p.strokeWeight !== undefined && "strokeWeight" in node) node.strokeWeight = p.strokeWeight;

  if (node.type === "TEXT") {
    const family = p.fontFamily || (node.fontName !== figma.mixed ? node.fontName.family : "Inter");
    const style = p.fontStyle || (node.fontName !== figma.mixed ? node.fontName.style : "Regular");
    await figma.loadFontAsync({ family, style });
    node.fontName = { family, style };
    if (p.characters !== undefined) node.characters = p.characters;
    if (p.fontSize !== undefined) node.fontSize = p.fontSize;
    if (p.textAlign !== undefined) node.textAlignHorizontal = p.textAlign;
    const textColor = p.textColor || p.fill;
    if (textColor) node.fills = [hexToPaint(textColor)];
  } else if (p.fill !== undefined && "fills" in node) {
    node.fills = [hexToPaint(p.fill)];
  }

  if (node.type === "FRAME") {
    if (p.layoutMode !== undefined) node.layoutMode = p.layoutMode;
    for (const key of ["itemSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "primaryAxisAlignItems", "counterAxisAlignItems"]) {
      if (p[key] !== undefined) node[key] = p[key];
    }
  }
}

// ---- Generic access to the full Figma plugin API ----

function hexToRgba(hex) {
  const h = hex.replace("#", "");
  const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
}

const HEX = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

// Recursively turns any "color": "#RRGGBB[AA]" into {r,g,b,a}.
function deepColor(v) {
  if (Array.isArray(v)) return v.map(deepColor);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = k === "color" && typeof val === "string" && HEX.test(val) ? hexToRgba(val) : deepColor(val);
    return out;
  }
  return v;
}

function toPaint(p) {
  if (typeof p === "string") return hexToPaint(p);
  const paint = deepColor(p);
  if (paint.type === "SOLID" && paint.color && "a" in paint.color) {
    const { a, ...rgb } = paint.color;
    paint.color = rgb;
    if (paint.opacity === undefined && a !== 1) paint.opacity = a;
  }
  if (paint.type && paint.type.startsWith("GRADIENT") && !paint.gradientTransform) paint.gradientTransform = [[1, 0, 0], [0, 1, 0]];
  return paint;
}

// Resolves {"$node": "id"} placeholders to real nodes.
async function resolveRefs(v) {
  if (Array.isArray(v)) return Promise.all(v.map(resolveRefs));
  if (v && typeof v === "object") {
    if (typeof v.$node === "string") return getNode(v.$node);
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = await resolveRefs(val);
    return out;
  }
  return v;
}

function serialize(v, depth = 0) {
  if (v === undefined) return null;
  if (v === figma.mixed) return "mixed";
  if (v && typeof v === "object" && typeof v.id === "string" && typeof v.type === "string" && "remove" in v) return summarize(v, 0);
  if (Array.isArray(v)) return v.map((x) => serialize(x, depth + 1));
  if (v && typeof v === "object" && depth < 6) {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = serialize(val, depth + 1);
    return out;
  }
  return v;
}

const GENERIC_SKIP = new Set(["nodeId", "parentId", "type", "width", "height", "props"]);

// Assigns any settable Figma node property. Hex colours inside fills/strokes/effects are converted.
async function setAny(node, props) {
  if (node.type === "TEXT") {
    const fn = props.fontName || (node.fontName !== figma.mixed ? node.fontName : { family: "Inter", style: "Regular" });
    await figma.loadFontAsync(fn);
    if (props.fontName) node.fontName = fn;
  }
  if (props.width !== undefined || props.height !== undefined) {
    node.resize(props.width !== undefined ? props.width : node.width, props.height !== undefined ? props.height : node.height);
  }
  for (const [k, v] of Object.entries(props)) {
    if (GENERIC_SKIP.has(k) || k === "fontName") continue;
    if (k === "fills" || k === "strokes") node[k] = v.map(toPaint);
    else if (k === "fill") node.fills = [toPaint(v)];
    else if (k === "stroke") node.strokes = [toPaint(v)];
    else if (k === "effects" || k === "layoutGrids") node[k] = deepColor(v);
    else node[k] = v;
  }
}

const CREATORS = {
  FRAME: "createFrame", RECTANGLE: "createRectangle", ELLIPSE: "createEllipse", TEXT: "createText", LINE: "createLine",
  POLYGON: "createPolygon", STAR: "createStar", VECTOR: "createVector", SECTION: "createSection", COMPONENT: "createComponent",
  SLICE: "createSlice", SHAPE_WITH_TEXT: "createShapeWithText", CONNECTOR: "createConnector", TABLE: "createTable",
};

const BOOLEAN_OPS = { UNION: "union", SUBTRACT: "subtract", INTERSECT: "intersect", EXCLUDE: "exclude" };

const handlers = {
  // create_any: any node type. GROUP / BOOLEAN_OPERATION / COMPONENT_SET / INSTANCE take nodeIds or componentId.
  async create_any(p) {
    const parent = await getParent(p.parentId);
    const props = p.props || {};
    let node;
    if (p.type === "GROUP" || BOOLEAN_OPS[p.operation]) {
      const nodes = await Promise.all((p.nodeIds || []).map(getNode));
      if (!nodes.length) throw new Error("nodeIds is required");
      node = p.type === "GROUP" ? figma.group(nodes, parent) : figma[BOOLEAN_OPS[p.operation]](nodes, parent);
    } else if (p.type === "INSTANCE") {
      const component = await getNode(p.componentId);
      if (component.type !== "COMPONENT") throw new Error("componentId must be a COMPONENT node");
      node = component.createInstance();
      parent.appendChild(node);
    } else if (p.type === "COMPONENT_SET") {
      const nodes = await Promise.all((p.nodeIds || []).map(getNode));
      node = figma.combineAsVariants(nodes, parent);
    } else if (CREATORS[p.type]) {
      node = figma[CREATORS[p.type]]();
      if (node.parent !== parent) parent.appendChild(node);
    } else throw new Error("Unsupported node type " + p.type);
    await setAny(node, { ...props, ...(p.type === "TEXT" && !props.characters ? { characters: "" } : {}) });
    return summarize(node, 0);
  },
  // set_properties: assign any properties on any node.
  async set_properties(p) {
    const node = await getNode(p.nodeId);
    if (p.parentId) (await getParent(p.parentId)).appendChild(node);
    await setAny(node, p.props || {});
    return summarize(node, 0);
  },
  // get_properties: read any properties (or all enumerable ones) from a node.
  async get_properties(p) {
    const node = await getNode(p.nodeId);
    const keys = p.properties && p.properties.length ? p.properties : Object.keys(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(node))).filter((k) => k !== "constructor");
    const out = { id: node.id, type: node.type };
    for (const k of keys) {
      try {
        const v = node[k];
        if (typeof v !== "function") out[k] = serialize(v);
      } catch (e) {
        out[k] = "unavailable";
      }
    }
    return out;
  },
  // call_method: call any method on a node (or on figma itself when nodeId is omitted).
  async call_method(p) {
    const root = p.nodeId ? await getNode(p.nodeId) : figma;
    const path = p.method.split(".");
    const name = path.pop();
    const target = path.reduce((o, k) => (o == null ? o : o[k]), root);
    const fn = target == null ? undefined : target[name];
    if (typeof fn !== "function") throw new Error("Unknown method " + p.method);
    const args = await resolveRefs(p.args || []);
    return serialize(await fn.apply(target, args));
  },
  // export_node: PNG/JPG/SVG/PDF as base64.
  async export_node(p) {
    const node = await getNode(p.nodeId);
    const bytes = await node.exportAsync({ format: p.format || "PNG", constraint: { type: "SCALE", value: p.scale || 1 } });
    return { format: p.format || "PNG", base64: figma.base64Encode(bytes) };
  },
  async get_selection() {
    return figma.currentPage.selection.map((n) => summarize(n, 0));
  },
  async get_node({ nodeId, depth }) {
    return summarize(await getNode(nodeId), depth);
  },
  async create_node(p) {
    const parent = await getParent(p.parentId);
    let node;
    if (p.type === "FRAME") node = figma.createFrame();
    else if (p.type === "RECTANGLE") node = figma.createRectangle();
    else if (p.type === "ELLIPSE") node = figma.createEllipse();
    else if (p.type === "TEXT") node = figma.createText();
    else throw new Error("Unsupported node type " + p.type);
    parent.appendChild(node);
    await applyProps(node, p);
    return summarize(node, 0);
  },
  async update_node(p) {
    const node = await getNode(p.nodeId);
    if (p.parentId) (await getParent(p.parentId)).appendChild(node);
    await applyProps(node, p);
    return summarize(node, 0);
  },
  async clone_node(p) {
    const node = await getNode(p.nodeId);
    if (!("clone" in node)) throw new Error("Node " + p.nodeId + " cannot be cloned");
    const clone = node.clone();
    if (p.parentId) (await getParent(p.parentId)).appendChild(clone);
    return summarize(clone, 0);
  },
  async delete_node(p) {
    const node = await getNode(p.nodeId);
    const summary = summarize(node, 0);
    node.remove();
    return { deleted: summary };
  },
};

figma.ui.onmessage = async (msg) => {
  if (msg.type === "ui-ready") return hello();
  if (msg.type !== "command") return;
  const { id, command, params } = msg.payload;
  try {
    const handler = handlers[command];
    if (!handler) throw new Error("Unknown command " + command);
    const result = await handler(params || {});
    figma.ui.postMessage({ type: "response", payload: { id, ok: true, result } });
  } catch (error) {
    figma.ui.postMessage({ type: "response", payload: { id, ok: false, error: String(error && error.message ? error.message : error) } });
  }
};

figma.on("currentpagechange", hello);
