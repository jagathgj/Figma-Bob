import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { FigmaBridge } from "./bridge";
import { figmaRequest } from "./rest";
import { toText, tools, type ToolDeps } from "../shared/tools";

export const HOST = "127.0.0.1";
const ALLOWED_HOSTS = new Set([HOST, "localhost", "[::1]"]);
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export interface HubOptions {
  port: number;
  /** Shared secret Bob must present as a Bearer token. Not the Figma token. */
  localKey: string;
  getFigmaToken: () => Promise<string | undefined>;
  log: (message: string) => void;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export class Hub {
  readonly bridge = new FigmaBridge();
  private server?: Server;
  private tokenPresent = false;

  constructor(private readonly options: HubOptions) {}

  get running(): boolean {
    return this.server?.listening === true;
  }

  get port(): number {
    return this.options.port;
  }

  get hasToken(): boolean {
    return this.tokenPresent;
  }

  setTokenPresent(present: boolean): void {
    this.tokenPresent = present;
  }

  async start(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    this.bridge.attach(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => {
        reject(
          error.code === "EADDRINUSE"
            ? new Error(
                `Port ${this.options.port} is already in use (another Bob window?). Change "figmaBob.port" in Settings.`
              )
            : error
        );
      });
      server.listen(this.options.port, HOST, () => resolve());
    });
    this.server = server;
    this.options.log(`Listening on http://${HOST}:${this.options.port}`);
  }

  async stop(): Promise<void> {
    this.bridge.dispose();
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private status(): unknown {
    return {
      tokenConfigured: this.tokenPresent,
      pluginConnected: this.bridge.connected,
      file: this.bridge.details.fileName,
      page: this.bridge.details.page,
      hint: !this.tokenPresent
        ? 'REST tools need a token: run "Figma for Bob: Set Access Token" in the Command Palette.'
        : !this.bridge.connected
          ? 'Canvas tools need the plugin: run "Bob Figma Bridge" from Plugins > Development in Figma desktop.'
          : "Everything is connected.",
    };
  }

  private deps(): ToolDeps {
    return {
      rest: async (method, path, options) => figmaRequest(await this.options.getFigmaToken(), method, path, options),
      canvas: (command, params) => this.bridge.send(command, params),
      status: () => this.status(),
    };
  }

  private createMcpServer(): McpServer {
    const mcp = new McpServer({ name: "figma-bob", version: "0.1.0" });
    const deps = this.deps();
    for (const tool of tools) {
      mcp.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.readOnly, openWorldHint: true },
        },
        async (args: unknown): Promise<ToolResult> => {
          try {
            return { content: [{ type: "text", text: toText(await tool.execute(args, deps)) }] };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.options.log(`${tool.name} failed: ${message}`);
            return { content: [{ type: "text", text: message }], isError: true };
          }
        }
      );
    }
    return mcp;
  }

  private authorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? "";
    const expected = Buffer.from(`Bearer ${this.options.localKey}`);
    const actual = Buffer.from(header);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body: string): void => {
      res.writeHead(status, { "Content-Type": "text/plain" }).end(body);
    };

    const hostName = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!ALLOWED_HOSTS.has(hostName) || req.headers.origin) return reply(403, "Forbidden");
    if (new URL(req.url ?? "/", `http://${HOST}`).pathname !== "/mcp") return reply(404, "Not found");
    if (!this.authorized(req)) return reply(401, "Unauthorized");
    if (req.method !== "POST") return reply(405, "Method not allowed");

    try {
      const body = await readJson(req);
      const mcp = this.createMcpServer();
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      this.options.log(`Request error: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) reply(400, "Bad request");
    }
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

export const newLocalKey = (): string => `${randomUUID()}${randomUUID()}`.replace(/-/g, "");
