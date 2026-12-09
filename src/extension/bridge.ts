import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

const COMMAND_TIMEOUT_MS = 30_000;
export const BRIDGE_PATH = "/bridge";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeError extends Error {}

export interface BridgeInfo {
  fileName?: string;
  page?: string;
  editorType?: string;
}

/**
 * WebSocket endpoint the Figma plugin UI connects to. Attached to the shared
 * loopback HTTP server. Connections from web pages (http/https Origin) are
 * rejected; Figma plugin iframes send Origin "null".
 */
export class FigmaBridge {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 10 * 1024 * 1024 });
  private client?: WebSocket;
  private info: BridgeInfo = {};
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<() => void>();

  constructor() {
    this.wss.on("connection", (socket) => {
      this.client?.close();
      this.client = socket;
      socket.on("message", (raw) => this.handleMessage(raw.toString()));
      socket.on("close", () => {
        if (this.client !== socket) return;
        this.client = undefined;
        this.info = {};
        this.rejectAll(new BridgeError("Figma plugin disconnected"));
        this.emit();
      });
      socket.on("error", () => socket.close());
      this.emit();
    });
  }

  /** Handles an HTTP upgrade request; returns false if the request is not for the bridge. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== BRIDGE_PATH) return false;
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
    return true;
  }

  attach(server: Server): void {
    server.on("upgrade", (req, socket, head) => {
      if (!this.handleUpgrade(req, socket, head)) socket.destroy();
    });
  }

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get connected(): boolean {
    return this.client?.readyState === WebSocket.OPEN;
  }

  get details(): BridgeInfo {
    return this.info;
  }

  async send(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const client = this.client;
    if (!client || client.readyState !== WebSocket.OPEN) {
      throw new BridgeError(
        'The Figma plugin is not connected. In Figma desktop, run Plugins > Development > "Bob Figma Bridge" and keep its window open.'
      );
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError(`The Figma plugin did not respond to "${command}" within ${COMMAND_TIMEOUT_MS / 1000}s`));
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      client.send(JSON.stringify({ id, command, params }));
    });
  }

  dispose(): void {
    this.rejectAll(new BridgeError("Bridge stopped"));
    this.client?.close();
    this.wss.close();
  }

  private handleMessage(raw: string): void {
    let message: { id?: string; type?: string; ok?: boolean; result?: unknown; error?: string; info?: BridgeInfo };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.type === "hello") {
      this.info = message.info ?? {};
      this.emit();
      return;
    }
    if (!message.id) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new BridgeError(message.error ?? "Plugin command failed"));
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
