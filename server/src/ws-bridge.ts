/**
 * WebSocket bridge: accepts the editor extension connection and routes
 * MCP tool calls to it as bridge/task messages, awaiting bridge/result.
 */
import { WebSocketServer, type WebSocket } from 'ws';

// 端口必须是 3579：标准版编辑器页面 CSP 的 connect-src 白名单
// 只放行 ws://127.0.0.1:3579（见 docs/api-surface.md 实测记录）。
export const WS_PORT = 3579;
export const WS_PATH = '/easyeda-std/ws';

type Pending = {
	resolve: (value: unknown) => void;
	reject: (reason: Error) => void;
	timer: NodeJS.Timeout;
};

let socket: WebSocket | null = null;
const pending = new Map<string, Pending>();

function nextRequestId(): string {
	return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function handleClientMessage(raw: string): void {
	let msg: any;
	try {
		msg = JSON.parse(raw);
	} catch {
		return;
	}
	if (!msg || typeof msg !== 'object') return;
	if (msg.type === 'bridge/result' && typeof msg.requestId === 'string') {
		const p = pending.get(msg.requestId);
		if (!p) return;
		pending.delete(msg.requestId);
		clearTimeout(p.timer);
		if (msg.ok) p.resolve(msg.result);
		else p.reject(new Error(String(msg.error ?? 'bridge error')));
	}
}

/** Start listening. Resolves once the endpoint is open for the extension. */
export function startWsBridge(port = WS_PORT): Promise<WebSocketServer> {
	return new Promise((resolve, reject) => {
		const wss = new WebSocketServer({ host: '127.0.0.1', port, path: WS_PATH, maxPayload: 24 * 1024 * 1024,
			verifyClient: ({req}: {req: import('node:http').IncomingMessage}) =>
				req.headers.host === '127.0.0.1:' + req.socket.localPort &&
				['https://lceda.cn','https://www.lceda.cn','https://easyeda.com'].includes(req.headers.origin ?? '') });
		wss.on('listening', () => {
			console.error(`[ws-bridge] listening on ws://127.0.0.1:${(wss.address() as import('net').AddressInfo).port}${WS_PATH}`);
			resolve(wss);
		});
		wss.on('error', reject);
		wss.on('connection', (client: WebSocket) => {
			let ready = false;
			const expire = setTimeout(() => client.close(1008, 'hello timeout'), 5000);
			client.on('error', () => client.terminate());
			client.on('message', data => {
				if (client.readyState !== 1) return;
				if (ready && socket === client) return handleClientMessage(data.toString());
				let msg;
				try { msg = JSON.parse(data.toString()); } catch { client.close(1008,'bad hello'); return; }
				if (msg?.type !== 'bridge/hello' || typeof msg.clientId !== 'string' || !msg.clientId) {
					client.close(1008,'invalid hello'); return;
				}
				if (socket) { client.close(4000,'another bridge connection is active'); return; }
				clearTimeout(expire);
				socket = client;
				ready = true;
				client.send(JSON.stringify({type:'bridge/welcome'}));
			});
			client.on('close', () => {
				clearTimeout(expire);
				if (client !== socket) return;
				socket = null;
				for (const [id,p] of pending) {
					clearTimeout(p.timer);
					p.reject(new Error('editor extension disconnected'));
					pending.delete(id);
				}
			});
		});
	});
}

export function isConnected(): boolean {
	return socket !== null && socket.readyState === 1;
}

/**
 * Send an api(cmd, options) request to the editor and await its result.
 * Rejects if no extension is connected or it does not answer in time.
 */
export function callEditor(cmd: string, options: unknown, timeoutMs = 60000): Promise<unknown> {
	if (!isConnected() || socket === null) {
		return Promise.reject(
			new Error('EasyEDA Standard editor not connected. Open the editor with the MCP Bridge extension installed.')
		);
	}
	const requestId = nextRequestId();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			pending.delete(requestId);
			reject(new Error(`editor did not answer '${cmd}' within ${timeoutMs}ms`));
		}, timeoutMs);
		pending.set(requestId, { resolve, reject, timer });
		socket!.send(JSON.stringify({ type: 'bridge/task', requestId, cmd, options }));
	});
}
