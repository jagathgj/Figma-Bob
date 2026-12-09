import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { Hub, HOST, newLocalKey } from "./hub";
import { figmaRequest } from "./rest";
import { WelcomePanel, type SaveResult, type WelcomeActions } from "./welcome";

const TOKEN_SECRET = "figmaBob.accessToken";
const LOCAL_KEY_SECRET = "figmaBob.localKey";
const SERVER_NAME = "figma-bob";

const SLASH_COMMAND = `---
description: Work with Figma through the Figma for Bob extension
argument-hint: <what to do in Figma>
---
Use the figma-bob MCP tools to handle the request the user typed after /figma-bob in this message.

1. Call figma_bridge_status first.
   - If tokenConfigured is false, tell the user to run "Figma for Bob: Set Access Token".
   - If pluginConnected is false and the task needs the canvas, tell the user to run the Figma for Bob plugin in Figma desktop and keep its window open.
   - If the figma-bob tools are not available, tell the user to run "Figma for Bob: Connect Bob to Figma" and refresh MCP servers.
2. Before you change anything, activate the figma-bob-canvas skill and follow it. It reads the page, picks empty space and protects existing artwork.
3. Edit with the figma_canvas_* tools, and check the result.
4. If no request was given, ask the user what they want to do in Figma.
`;

async function installSlashCommand(): Promise<void> {
  const file = path.join(os.homedir(), ".bob", "commands", "figma-bob.md");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, SLASH_COMMAND, "utf8");
}

async function installSkill(context: vscode.ExtensionContext): Promise<void> {
  const target = path.join(os.homedir(), ".bob", "skills", "figma-bob-canvas", "SKILL.md");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(vscode.Uri.joinPath(context.extensionUri, "skill", "SKILL.md").fsPath, target);
}

let hub: Hub | undefined;
let statusItem: vscode.StatusBarItem;
let output: vscode.OutputChannel;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  output = vscode.window.createOutputChannel("Figma for Bob");
  context.subscriptions.push(output);
  const log = (message: string): void => output.appendLine(`[${new Date().toISOString()}] ${message}`);

  let localKey = await context.secrets.get(LOCAL_KEY_SECRET);
  if (!localKey) {
    localKey = newLocalKey();
    await context.secrets.store(LOCAL_KEY_SECRET, localKey);
  }

  const port = vscode.workspace.getConfiguration("figmaBob").get<number>("port", 3055);
  hub = new Hub({
    port,
    localKey,
    getFigmaToken: () => Promise.resolve(context.secrets.get(TOKEN_SECRET)),
    log,
  });

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  statusItem.command = "figmaBob.showStatus";
  context.subscriptions.push(statusItem);

  const refreshTokenFlag = async (): Promise<void> => {
    hub?.setTokenPresent(Boolean(await context.secrets.get(TOKEN_SECRET)));
    renderStatus();
    WelcomePanel.refresh();
  };
  await refreshTokenFlag();
  context.subscriptions.push(
    context.secrets.onDidChange((e) => {
      if (e.key === TOKEN_SECRET) void refreshTokenFlag();
    }),
    {
      dispose: hub.bridge.onDidChange(() => {
        renderStatus();
        WelcomePanel.refresh();
      }),
    }
  );

  try {
    await hub.start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Failed to start: ${message}`);
    void vscode.window.showErrorMessage(`Figma for Bob could not start. ${message}`);
  }
  renderStatus();

  try {
    await installSlashCommand();
    await installSkill(context);
  } catch (error) {
    log(`Could not add the /figma-bob command or skill: ${error instanceof Error ? error.message : String(error)}`);
  }

  const register = (id: string, run: () => PromiseLike<unknown> | void): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async () => {
        try {
          await run();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log(`${id} failed: ${message}`);
          void vscode.window.showErrorMessage(`Figma for Bob: ${message}`);
        }
      })
    );
  };

  const welcomeActions: WelcomeActions = {
    getState: () => welcomeState(context, port, localKey),
    saveToken: (token) => saveToken(context, token),
    removeToken: () => removeToken(context),
    connectBob: () => connectBob(localKey, port),
    installPlugin: () => installPlugin(context, port),
  };

  register("figmaBob.setToken", () => setToken(context));
  register("figmaBob.removeToken", () => removeToken(context));
  register("figmaBob.connectBob", async () => {
    await connectBob(localKey, port);
    WelcomePanel.refresh();
  });
  register("figmaBob.installPlugin", async () => {
    await installPlugin(context, port);
    WelcomePanel.refresh();
  });
  register("figmaBob.showStatus", () => showStatus());
  register("figmaBob.openSetupGuide", () => WelcomePanel.show(welcomeActions));

  // First run: open the welcome screen.
  if (!context.globalState.get<boolean>("figmaBob.welcomed")) {
    await context.globalState.update("figmaBob.welcomed", true);
    WelcomePanel.show(welcomeActions);
  }
}

async function welcomeState(
  context: vscode.ExtensionContext,
  port: number,
  localKey: string
): ReturnType<WelcomeActions["getState"]> {
  const pluginManifest = vscode.Uri.joinPath(context.globalStorageUri, "figma-plugin", "manifest.json");
  const pluginInstalled = await vscode.workspace.fs.stat(pluginManifest).then(
    () => true,
    () => false
  );
  return {
    running: hub?.running ?? false,
    port,
    hasToken: hub?.hasToken ?? false,
    bobConnected: await isBobConnected(localKey, port),
    pluginInstalled,
    pluginConnected: hub?.bridge.connected ?? false,
    fileName: hub?.bridge.details.fileName,
  };
}

export async function deactivate(): Promise<void> {
  await hub?.stop();
}

function renderStatus(): void {
  if (!hub) return;
  if (!hub.running) {
    statusItem.text = "$(error) Figma";
    statusItem.tooltip = "Figma for Bob is not running. Click for details.";
  } else if (!hub.hasToken) {
    statusItem.text = "$(key) Figma: add token";
    statusItem.tooltip = "Click to see what's missing";
  } else if (!hub.bridge.connected) {
    statusItem.text = "$(plug) Figma: plugin off";
    statusItem.tooltip = "Token set. Open the Bob Figma Bridge plugin in Figma to edit designs.";
  } else {
    statusItem.text = "$(check) Figma";
    statusItem.tooltip = `Connected to ${hub.bridge.details.fileName ?? "Figma"}`;
  }
  statusItem.show();
}

/** Validates the token with Figma and stores it on success. Shared by the Command Palette and the welcome screen. */
async function saveToken(context: vscode.ExtensionContext, token: string): Promise<SaveResult> {
  let user: { handle?: string; email?: string };
  try {
    user = (await figmaRequest(token, "GET", "/v1/me")) as typeof user;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 401 || status === 403) {
      return {
        ok: false,
        message:
          "Figma did not accept that token. Check that you copied all of it, that it has not expired, and that it includes the current_user:read scope.",
      };
    }
    return {
      ok: false,
      message: `Could not reach Figma to check the token. ${error instanceof Error ? error.message : ""}`.trim(),
    };
  }
  await context.secrets.store(TOKEN_SECRET, token);
  return { ok: true, name: user.handle ?? user.email ?? "your account" };
}

async function setToken(context: vscode.ExtensionContext): Promise<void> {
  const token = await vscode.window.showInputBox({
    title: "Figma for Bob: paste your Figma access token",
    prompt: "figma.com > Settings > Security > Personal access tokens. Tick current_user:read and file_content:read at least. Stored encrypted on this computer.",
    placeHolder: "figd_...",
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length < 10 ? "That looks too short for a Figma token" : undefined),
  });
  if (token === undefined) return;

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Checking your Figma token..." },
    () => saveToken(context, token.trim())
  );
  if (!result.ok) {
    const retry = await vscode.window.showErrorMessage(result.message, "Try again", "Which scopes do I need?");
    if (retry === "Try again") await setToken(context);
    else if (retry === "Which scopes do I need?") await vscode.commands.executeCommand("figmaBob.openSetupGuide");
    return;
  }
  const pick = await vscode.window.showInformationMessage(`Signed in to Figma as ${result.name}.`, "Connect to Bob");
  if (pick === "Connect to Bob") await vscode.commands.executeCommand("figmaBob.connectBob");
}

async function removeToken(context: vscode.ExtensionContext): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    "Remove your Figma token from this computer?",
    { modal: true },
    "Remove"
  );
  if (confirm !== "Remove") return;
  await context.secrets.delete(TOKEN_SECRET);
  void vscode.window.showInformationMessage("Figma token removed.");
}

const mcpConfigPath = (): string => path.join(os.homedir(), ".bob", "settings", "mcp.json");

async function readMcpConfig(): Promise<{ mcpServers?: Record<string, unknown> }> {
  try {
    return JSON.parse(await fs.readFile(mcpConfigPath(), "utf8")) as { mcpServers?: Record<string, unknown> };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Could not read ${mcpConfigPath()}. Fix any JSON errors in that file and try again.`);
  }
}

async function isBobConnected(localKey: string, port: number): Promise<boolean> {
  try {
    const entry = (await readMcpConfig()).mcpServers?.[SERVER_NAME] as
      | { url?: string; headers?: Record<string, string> }
      | undefined;
    return entry?.url === `http://${HOST}:${port}/mcp` && entry.headers?.Authorization === `Bearer ${localKey}`;
  } catch {
    return false;
  }
}

/** Adds the extension's local endpoint to Bob's global mcp.json without touching other servers. */
async function connectBob(localKey: string, port: number): Promise<void> {
  const file = mcpConfigPath();
  const config = await readMcpConfig();
  config.mcpServers = {
    ...(config.mcpServers ?? {}),
    [SERVER_NAME]: {
      type: "streamable-http",
      url: `http://${HOST}:${port}/mcp`,
      headers: { Authorization: `Bearer ${localKey}` },
    },
  };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  void vscode.window.showInformationMessage(
    "Bob is connected to Figma. Try asking: \"What's in my Figma file?\" (paste the file link)."
  );
}

async function installPlugin(context: vscode.ExtensionContext, port: number): Promise<void> {
  const source = vscode.Uri.joinPath(context.extensionUri, "plugin-template");
  const target = vscode.Uri.joinPath(context.globalStorageUri, "figma-plugin");
  await vscode.workspace.fs.createDirectory(target);
  for (const name of ["manifest.json", "code.js", "ui.html"]) {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(source, name));
    const text = Buffer.from(bytes).toString("utf8").replaceAll("__PORT__", String(port));
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(target, name), Buffer.from(text, "utf8"));
  }
  const manifest = vscode.Uri.joinPath(target, "manifest.json");
  await vscode.env.clipboard.writeText(manifest.fsPath);
  const pick = await vscode.window.showInformationMessage(
    "Plugin files are ready (path copied). In Figma desktop: Plugins > Development > Import plugin from manifest..., then choose manifest.json.",
    "Show in folder"
  );
  if (pick === "Show in folder") await vscode.commands.executeCommand("revealFileInOS", manifest);
}

async function showStatus(): Promise<void> {
  if (!hub) return;
  const items: (vscode.QuickPickItem & { run?: string })[] = [
    {
      label: hub.running ? "$(check) Bob link is running" : "$(error) Bob link is not running",
      description: hub.running ? `port ${hub.port}` : "Change the port in Settings (figmaBob.port) and reload",
    },
    hub.hasToken
      ? { label: "$(check) Figma token saved", description: "Click to replace it", run: "figmaBob.setToken" }
      : { label: "$(key) Add your Figma token", description: "Needed to read files and comment", run: "figmaBob.setToken" },
    hub.bridge.connected
      ? {
          label: "$(check) Figma plugin connected",
          description: `${hub.bridge.details.fileName ?? ""} / ${hub.bridge.details.page ?? ""}`,
        }
      : { label: "$(plug) Install the Figma plugin", description: "Needed to edit designs", run: "figmaBob.installPlugin" },
    { label: "$(link) Connect Bob to Figma", description: "Adds this to Bob's MCP servers", run: "figmaBob.connectBob" },
    { label: "$(book) Open welcome screen", description: "Token field, scopes and setup steps", run: "figmaBob.openSetupGuide" },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: "Figma for Bob", placeHolder: "Status and setup" });
  if (pick?.run) await vscode.commands.executeCommand(pick.run);
}
