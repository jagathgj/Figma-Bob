import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

export interface Scope {
  name: string;
  why: string;
  required: boolean;
  note?: string;
}

/** Scopes to tick when generating a personal access token. */
export const SCOPES: Scope[] = [
  { name: "current_user:read", why: "Lets the extension check your token", required: true },
  { name: "file_content:read", why: "Read files, layers and images", required: true },
  { name: "file_comments:read", why: "Read comments", required: false },
  { name: "file_comments:write", why: "Post and delete comments", required: false },
  { name: "file_dev_resources:read", why: "Read Dev Mode links", required: false },
  { name: "file_dev_resources:write", why: "Add and remove Dev Mode links", required: false },
  { name: "file_variables:read", why: "Read variables", required: false, note: "Enterprise plan only" },
  { name: "file_variables:write", why: "Change variables", required: false, note: "Enterprise plan only" },
  { name: "library_content:read", why: "List published components and styles of a file", required: false },
  { name: "team_library_content:read", why: "List published components and styles of a team", required: false },
  { name: "file_versions:read", why: "Read version history", required: false },
  { name: "folders:read", why: "List files in a folder", required: false },
];

export type SaveResult = { ok: true; name: string } | { ok: false; message: string };

export interface WelcomeState {
  running: boolean;
  port: number;
  hasToken: boolean;
  bobConnected: boolean;
  pluginInstalled: boolean;
  pluginConnected: boolean;
  fileName?: string;
}

export interface WelcomeActions {
  getState(): Promise<WelcomeState>;
  saveToken(token: string): Promise<SaveResult>;
  removeToken(): Promise<void>;
  connectBob(): Promise<void>;
  installPlugin(): Promise<void>;
}

const MAX_TOKEN_LENGTH = 512;
const FIGMA_SETTINGS_URL = "https://www.figma.com/settings";
const FIGMA_HELP_URL = "https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens";

export class WelcomePanel {
  private static current: WelcomePanel | undefined;

  static show(actions: WelcomeActions): void {
    if (WelcomePanel.current) {
      WelcomePanel.current.panel.reveal(vscode.ViewColumn.Active);
      void WelcomePanel.current.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "figmaBob.welcome",
      "Figma for Bob",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    WelcomePanel.current = new WelcomePanel(panel, actions);
  }

  /** Pushes the latest status to the panel, if it is open. */
  static refresh(): void {
    void WelcomePanel.current?.refresh();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly actions: WelcomeActions
  ) {
    panel.webview.html = renderHtml();
    panel.onDidDispose(() => {
      WelcomePanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => void this.onMessage(message));
  }

  private async refresh(): Promise<void> {
    const state = await this.actions.getState();
    void this.panel.webview.postMessage({ type: "state", state });
  }

  private async onMessage(message: unknown): Promise<void> {
    if (typeof message !== "object" || message === null) return;
    const { type, token } = message as { type?: unknown; token?: unknown };
    try {
      switch (type) {
        case "ready":
          break;
        case "saveToken": {
          if (typeof token !== "string" || token.trim().length < 10 || token.length > MAX_TOKEN_LENGTH) {
            void this.panel.webview.postMessage({
              type: "tokenResult",
              result: { ok: false, message: "That doesn't look like a Figma token. Paste the whole value, starting with figd_." },
            });
            return;
          }
          const result = await this.actions.saveToken(token.trim());
          void this.panel.webview.postMessage({ type: "tokenResult", result });
          break;
        }
        case "removeToken":
          await this.actions.removeToken();
          break;
        case "connectBob":
          await this.actions.connectBob();
          break;
        case "installPlugin":
          await this.actions.installPlugin();
          break;
        case "openFigmaSettings":
          await vscode.env.openExternal(vscode.Uri.parse(FIGMA_SETTINGS_URL));
          return;
        case "openHelp":
          await vscode.env.openExternal(vscode.Uri.parse(FIGMA_HELP_URL));
          return;
        case "copyScopes":
          await vscode.env.clipboard.writeText(SCOPES.map((s) => s.name).join(" "));
          void this.panel.webview.postMessage({ type: "copied" });
          return;
        default:
          return;
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Figma for Bob: ${text}`);
    }
    await this.refresh();
  }
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

function renderHtml(): string {
  const nonce = randomBytes(16).toString("base64");
  const rows = SCOPES.map(
    (s) => `
        <tr>
          <td><code>${escapeHtml(s.name)}</code></td>
          <td>${escapeHtml(s.why)}${s.note ? ` <span class="muted">(${escapeHtml(s.note)})</span>` : ""}</td>
          <td><span class="tag ${s.required ? "req" : "opt"}">${s.required ? "Required" : "Optional"}</span></td>
        </tr>`
  ).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Figma for Bob</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: 13px; color: var(--vscode-foreground); padding: 0 24px 48px; max-width: 760px; margin: 0 auto; line-height: 1.5; }
  h1 { font-size: 22px; font-weight: 600; margin: 24px 0 4px; }
  h2 { font-size: 15px; font-weight: 600; margin: 0 0 8px; display: flex; align-items: center; gap: 10px; }
  p { margin: 6px 0; }
  .muted { color: var(--vscode-descriptionForeground); }
  section { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; padding: 16px 18px; margin: 16px 0; }
  .num { display: inline-flex; width: 22px; height: 22px; border-radius: 50%; align-items: center; justify-content: center; font-size: 12px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); flex: none; }
  .done .num { background: var(--vscode-testing-iconPassed, #388a34); color: #fff; }
  .state { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--vscode-descriptionForeground); }
  .done .state { color: var(--vscode-testing-iconPassed, #388a34); }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; }
  td { padding: 5px 8px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); vertical-align: top; }
  code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 1px 5px; border-radius: 3px; }
  .tag { font-size: 11px; padding: 1px 7px; border-radius: 10px; white-space: nowrap; }
  .tag.req { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .tag.opt { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); color: var(--vscode-descriptionForeground); }
  ol { padding-left: 20px; margin: 8px 0; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
  input[type=password], input[type=text] { flex: 1; min-width: 220px; padding: 5px 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px; font-family: var(--vscode-editor-font-family); }
  input:focus { outline: 1px solid var(--vscode-focusBorder); }
  button { padding: 5px 12px; border: none; border-radius: 2px; cursor: pointer; font-family: inherit; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: .5; cursor: default; }
  button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0; text-decoration: underline; }
  #msg { margin-top: 8px; min-height: 18px; }
  #msg.error { color: var(--vscode-errorForeground); }
  #msg.ok { color: var(--vscode-testing-iconPassed, #388a34); }
  ul { padding-left: 20px; }
</style>
</head>
<body>
  <h1>Figma for Bob</h1>
  <p class="muted">Let Bob read and edit your Figma designs. Three quick steps.</p>

  <section id="s1">
    <h2><span class="num">1</span> Add your Figma token <span class="state" id="st1"></span></h2>
    <ol>
      <li><button class="link" id="openSettings">Open figma.com &gt; Settings</button>, then choose the <b>Security</b> tab.</li>
      <li>Under <b>Personal access tokens</b>, choose <b>Generate new token</b>. Name it "Bob" and set an expiry.</li>
      <li>Tick these scopes:</li>
    </ol>
    <table>${rows}
    </table>
    <div class="row">
      <button class="secondary" id="copyScopes">Copy scope names</button>
      <span class="muted" id="copied"></span>
    </div>
    <p class="muted">For view-only use, the two required scopes are enough. Editing shapes and text goes through the Figma plugin in step 3 and needs no scope.</p>
    <ol start="4">
      <li>Generate the token, copy it (it starts with <code>figd_</code>) and paste it here. Figma shows it only once.</li>
    </ol>
    <div class="row">
      <input type="password" id="token" placeholder="figd_..." autocomplete="off" spellcheck="false" aria-label="Figma access token">
      <button id="save">Save token</button>
      <button class="secondary" id="remove" hidden>Remove token</button>
    </div>
    <div id="msg" role="status" aria-live="polite"></div>
    <p class="muted">Your token is checked with Figma, then stored encrypted on this computer. It is never written to a file or shown again. <button class="link" id="openHelp">Figma's token guide</button></p>
  </section>

  <section id="s2">
    <h2><span class="num">2</span> Connect Bob <span class="state" id="st2"></span></h2>
    <p>Adds one Figma entry to Bob's tool list. Your other tools are not touched.</p>
    <div class="row"><button id="connect">Connect Bob to Figma</button></div>
  </section>

  <section id="s3">
    <h2><span class="num">3</span> Install the Figma plugin to edit designs <span class="state" id="st3"></span></h2>
    <p>Optional. Without it Bob can read files and comments. With it Bob can create and change shapes and text. Needs the Figma desktop app.</p>
    <ol>
      <li>Click <b>Install Figma plugin</b>. The file location is copied.</li>
      <li>In Figma desktop open a design file, then go to <b>Plugins &gt; Development &gt; Import plugin from manifest...</b> and pick <code>manifest.json</code>.</li>
      <li>Run <b>Plugins &gt; Development &gt; Bob Figma Bridge</b> and leave its small window open.</li>
    </ol>
    <div class="row"><button id="plugin">Install Figma plugin</button></div>
  </section>

  <section>
    <h2>Try it</h2>
    <ul>
      <li>"Create a 320 by 200 card with a blue background and a title in my open Figma file."</li>
      <li>"List the comments on &lt;paste a Figma link&gt;."</li>
      <li>"Rename the selected layer to Hero."</li>
    </ul>
    <p class="muted">Changes made through the plugin can be undone in Figma with Cmd+Z.</p>
  </section>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (type, extra) => vscode.postMessage({ type, ...extra });

  function mark(sectionId, stateId, done, doneText, todoText) {
    $(sectionId).classList.toggle("done", done);
    $(stateId).textContent = done ? doneText : todoText;
  }

  function render(s) {
    mark("s1", "st1", s.hasToken, "Token saved", "Needs a token");
    mark("s2", "st2", s.bobConnected, "Connected", "Not connected");
    mark("s3", "st3", s.pluginConnected, "Plugin connected" + (s.fileName ? ": " + s.fileName : ""),
      s.pluginInstalled ? "Plugin not running" : "Not installed");
    $("remove").hidden = !s.hasToken;
    $("save").textContent = s.hasToken ? "Replace token" : "Save token";
    $("connect").textContent = s.bobConnected ? "Reconnect Bob to Figma" : "Connect Bob to Figma";
    if (!s.running) {
      setMsg("The local link to Bob is not running. Port " + s.port + " may be in use by another Bob window.", true);
    }
  }

  function setMsg(text, isError, isOk) {
    const el = $("msg");
    el.textContent = text;
    el.className = isError ? "error" : isOk ? "ok" : "";
  }

  $("save").addEventListener("click", () => {
    const value = $("token").value;
    if (!value.trim()) { setMsg("Paste your token first.", true); return; }
    $("save").disabled = true;
    setMsg("Checking your token with Figma...");
    send("saveToken", { token: value });
  });
  $("token").addEventListener("keydown", (e) => { if (e.key === "Enter") $("save").click(); });
  $("remove").addEventListener("click", () => send("removeToken"));
  $("connect").addEventListener("click", () => send("connectBob"));
  $("plugin").addEventListener("click", () => send("installPlugin"));
  $("openSettings").addEventListener("click", () => send("openFigmaSettings"));
  $("openHelp").addEventListener("click", () => send("openHelp"));
  $("copyScopes").addEventListener("click", () => send("copyScopes"));

  window.addEventListener("message", (event) => {
    const m = event.data;
    if (m.type === "state") render(m.state);
    if (m.type === "copied") { $("copied").textContent = "Copied"; setTimeout(() => { $("copied").textContent = ""; }, 2000); }
    if (m.type === "tokenResult") {
      $("save").disabled = false;
      if (m.result.ok) {
        $("token").value = "";
        setMsg("Signed in to Figma as " + m.result.name + ".", false, true);
      } else {
        setMsg(m.result.message, true);
      }
    }
  });

  send("ready");
</script>
</body>
</html>`;
}
