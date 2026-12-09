# Figma for Bob

Let Bob read and edit your Figma designs. Paste your Figma token once on a welcome screen. There are no config files to edit.

## Set up (about two minutes)

A welcome screen opens the first time the extension loads. To reopen it, run **Figma for Bob: Open Welcome Screen** from the Command Palette (Cmd+Shift+P). It has everything on one page:

1. **Add your Figma token.** The screen lists the scopes to tick, with a Copy button. Create the token at figma.com > Settings > Security > Personal access tokens, then paste it into the field and press **Save token**. The extension checks it with Figma and stores it encrypted in your computer's secure storage.
2. **Connect Bob.** Adds one entry to Bob's MCP servers. Your other servers are left alone.
3. **Install the Figma plugin** (only needed to edit designs). Then in Figma desktop: Plugins > Development > Import plugin from manifest..., pick the `manifest.json` shown, and run **Bob Figma Bridge**. Keep its window open.

Each step shows a live status. The status bar item at the bottom right also shows what is missing. If you prefer the Command Palette, **Figma for Bob: Set Access Token** does step 1 in a prompt.

## What Bob can do

| Needs | What |
|---|---|
| Token only | Read files and nodes, export images, read and post comments, read variables, manage Dev Mode links, list published components and styles, read version history, list files in a folder. Writing variables needs a Figma Enterprise plan. |
| Token and plugin | Create, change, duplicate and delete frames, rectangles, ellipses and text on the canvas. Undo with Cmd+Z in Figma. |

## Token scopes

| Scope | Needed for |
|---|---|
| `current_user:read` | Checking the token when you paste it (required) |
| `file_content:read` | Reading files, nodes and rendering images |
| `file_comments:read` / `file_comments:write` | Reading, posting and deleting comments |
| `file_dev_resources:read` / `file_dev_resources:write` | Dev Mode links |
| `file_variables:read` / `file_variables:write` | Variables (Enterprise plan only) |
| `library_content:read` | Published components and styles of a file |
| `team_library_content:read` | Published components and styles of a team |
| `file_versions:read` | Version history |
| `folders:read` | Files in a folder |

Canvas editing goes through the plugin and needs no scope. Tick only what you need. A tool whose scope is missing returns a clear Figma error.

## Security

- Your Figma token is stored with the editor's `SecretStorage` (OS keychain). It is never written to `mcp.json`.
- Bob talks to a server on `127.0.0.1` that requires a random local key. Web pages cannot reach it: requests with a browser `Origin` are rejected.
- The key in `~/.bob/settings/mcp.json` only works with this local endpoint. It is not your Figma token.

## Commands

- Open Welcome Screen
- Set Access Token / Remove Access Token
- Connect Bob to Figma
- Install Figma Plugin
- Show Status

## Settings

- `figmaBob.port` (default 3055). Change only if another app uses it. Reload, then re-run Connect Bob to Figma and Install Figma Plugin.

## Troubleshooting

- **"Port 3055 is already in use"**: another Bob window already runs this extension. Close it, or change `figmaBob.port`.
- **Status says "plugin off"**: run Bob Figma Bridge in Figma desktop and keep its window open.
- **"Figma did not accept that token"**: generate a new token and paste the whole value.
