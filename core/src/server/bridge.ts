import { createServer, type Server as HttpServer } from 'node:http';
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * The MCP server owns the WebSocket *server*; the editor-side script is the
 * *client* and reconnects on drop (the editor is the flaky end of the link).
 *
 * The port is NOT configurable in practice. The EasyEDA desktop client injects a
 * CSP whose connect-src allows exactly `http://127.0.0.1:3579` and
 * `ws://127.0.0.1:3579` and nothing else insecure. Any other port is blocked by
 * Chromium before a packet is emitted — no error, no traffic, total silence.
 * See FINDINGS.md §6.
 */
export const BRIDGE_PORT = 3579;
export const PROTOCOL = 'easyeda-std-bridge/0.1';

export type BridgeState = 'no-server' | 'awaiting-editor' | 'connected';

interface Pending {
  resolve: (value: RpcReply) => void;
  timer: NodeJS.Timeout;
}

export interface RpcReply {
  id: number;
  ok: boolean;
  result?: unknown;
  resultType?: string;
  error?: string;
  stack?: string;
}

export class Bridge {
  private http: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private editor: WebSocket | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  /** Set when the port is held by something else — surfaced by the doctor tool. */
  public listenError: string | null = null;
  public editorHello: string | null = null;
  public connectedAt: number | null = null;
  /** Pair only the locally generated editor script. The pairing key is not served. */
  private token = randomBytes(32).toString('hex');
  constructor(bridgeScriptPath?: string, private readonly port = BRIDGE_PORT) {
    if (!bridgeScriptPath) return;
    const prior=process.env.EASYEDA_PAIR_DIR;
    if(prior && this.port===BRIDGE_PORT){
      this.token=readFileSync(join(prior,'pair.key'),'utf8').trim();
      if (!/^[a-f0-9]{64}$/.test(this.token)) throw new Error('Invalid existing pairing key');
      return;
    }
    const dir = join(dirname(bridgeScriptPath),'local');
    mkdirSync(dir,{recursive:true});
    const secret = join(dir,'pair.key');
    if (!existsSync(secret)) writeFileSync(secret,this.token,{flag:'wx',mode:0o600});
    this.token = readFileSync(secret,'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(this.token)) throw new Error('Invalid local pairing key');
    const path = join(dir,'connect.js');
    const script = readFileSync(bridgeScriptPath,'utf8').replace('__PAIR__',this.token);
    if (!existsSync(path) || readFileSync(path,'utf8') !== script)
      writeFileSync(path,script,{mode:0o600});
  }

  get state(): BridgeState {
    if (!this.wss) return 'no-server';
    return this.editor && this.editor.readyState === 1 ? 'connected' : 'awaiting-editor';
  }

  async start(): Promise<void> {
    return new Promise((resolve) => {
      const http = createServer((req, res) => {
        if (req.headers.host !== '127.0.0.1:'+this.port || req.headers.origin || req.url !== '/status') {
          res.writeHead(403); res.end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ protocol: PROTOCOL, state: this.state }));
      });

      http.on('error', (err: NodeJS.ErrnoException) => {
        this.listenError =
          err.code === 'EADDRINUSE'
            ? `port ${BRIDGE_PORT} is already in use — another MCP server instance, or EasyEDA's own local helper, is holding it`
            : String(err.message ?? err);
        resolve();
      });

      const wss = new WebSocketServer({ server: http, maxPayload: 24*1024*1024,
        verifyClient: ({req}:{req:import('node:http').IncomingMessage}) => req.headers.host === '127.0.0.1:'+this.port
          && ['https://lceda.cn','https://easyeda.com','https://www.lceda.cn'].includes(req.headers.origin ?? '')
          && req.url === '/editor/' + this.token });
      wss.on('connection', (ws) => this.onConnection(ws));
      // The WebSocketServer re-emits the HTTP server's listen errors. Without a
      // handler here an EADDRINUSE becomes an unhandled 'error' event and kills the
      // process — instead of the doctor reporting a busy port, which is the whole
      // point of tracking listenError.
      wss.on('error', () => void 0);

      http.listen(this.port, '127.0.0.1', () => {
        this.http = http;
        this.wss = wss;
        this.listenError = null;
        resolve();
      });
    });
  }

  private onConnection(ws: WebSocket): void {
    // Opt-in upgrade mode for a Standard tab still running the previous
    // extension. Admit only adapters with the guarded PCB protocol.
    let probe: NodeJS.Timeout | undefined;
    const admit = () => {
      if (this.editor && ws !== this.editor) {ws.close(1008,'Already paired');return;}
      this.editor = ws;
      this.editorHello = PROTOCOL;
      this.connectedAt = Date.now();
    };
    ws.on('message', (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return; // ignore non-JSON chatter
      }

      // Handshake: confirm we are talking to our own bridge, not whatever else
      // may legitimately want port 3579.
      if (ws.readyState !== 1) return;
      if (probe) {
        if (msg.id !== -1) return;
        clearTimeout(probe);
        probe = undefined;
        const caps = msg.result as Record<string,unknown> | undefined;
        if (msg.ok !== true || caps?.id !== 'mcpbridge' || caps.documentProtocol !== 1 ||
            caps.guarded !== true || !Array.isArray(caps.documentTypes) || !caps.documentTypes.includes('3') ||
            !Array.isArray(caps.operations) || !caps.operations.includes('applyDocument')) {
          console.error('[bridge] retired incompatible editor adapter');
          ws.close(4000,'Guarded PCB bridge required');
          return;
        }
        admit();
        return;
      }
      if (msg.hello === PROTOCOL) {
        if (this.editor === ws) return;
        if (this.editor) {ws.close(1008,'Already paired');return;}
        if (process.env.EASYEDA_REQUIRE_PCB_BRIDGE === '1') {
          probe = setTimeout(() => ws.close(1013,'Adapter probe timeout'), 10000);
          ws.send(JSON.stringify({id:-1,method:'stdAction',params:{action:'capabilities'}}));
          return;
        }
        admit();
        return;
      }

      if (ws !== this.editor) return;
      const id = msg.id;
      if (typeof id === 'number') {
        const p = this.pending.get(id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(id);
          p.resolve(msg as unknown as RpcReply);
        }
      }
    });

    ws.on('close', () => {
      if (probe) clearTimeout(probe);
      if (this.editor === ws) {
        this.editor = null;
        this.editorHello = null;
        this.connectedAt = null;
      }
    });
    ws.on('error', () => void 0);
  }

  /** Call an api() method inside the editor. Rejects if no editor is attached. */
  async call(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<RpcReply> {
    if (!this.editor || this.editor.readyState !== 1) {
      throw new Error('no editor connected');
    }
    const id = this.nextId++;
    return new Promise<RpcReply>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, error: `timed out after ${timeoutMs}ms waiting for the editor` });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.editor!.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Fetch the active document.
   *
   * Returns null when no document is open. Note that api() returns undefined both
   * for "no document" and for an unknown method name — the dispatcher swallows
   * unknown methods silently (FINDINGS.md §3) — so callers must not read a null
   * here as proof that nothing is open.
   */
  async getSource(): Promise<unknown | null> {
    const reply = await this.call('getSource', { type: 'json' });
    if (!reply.ok) throw new Error(reply.error ?? 'getSource failed');
    return reply.result ?? null;
  }

  /**
   * Write a document back to the LIVE editor.
   *
   * There is no safe mode. `createNew: true` is documented as opening the result in
   * a new tab; against the real editor it does not — it overwrites the open document
   * (FINDINGS.md §11). So this always passes `createNew: false` and states plainly
   * what it is doing, rather than implying a sandbox that does not exist.
   *
   * Callers must snapshot first and verify afterwards. See writeVerified().
   */
  async applySource(doc: unknown): Promise<void> {
    const reply = await this.call('applySource', { source: doc as Record<string, unknown>, createNew: false }, 60_000);
    // applySource returns undefined on success AND for an unknown method name, so
    // its return value proves nothing. Verification is the caller's job.
    if (!reply.ok) throw new Error(reply.error ?? 'applySource failed');
  }

  async stop(): Promise<void> {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.wss?.clients.forEach(c=>c.terminate());
    this.wss?.close();
    this.http?.close();
    this.wss = null;
    this.http = null;
  }
}
