// Runs when the extension is uninstalled (vscode:uninstall). Removes the /figma-bob command and the figma-bob-canvas skill.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

try {
  fs.rmSync(path.join(os.homedir(), ".bob", "commands", "figma-bob.md"), { force: true });
  fs.rmSync(path.join(os.homedir(), ".bob", "skills", "figma-bob-canvas"), { recursive: true, force: true });
} catch {
  // Nothing to clean up if the file is missing or cannot be removed.
}
