import {registerPcb} from './pcb.js';
import {registerDocument} from './document.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as standalone from './ws-bridge.js';
import { registerLibrary } from './library.js';

const SOURCE_TYPE_NOTE =
	`IMPORTANT (EasyEDA Standard edition): there are no fine-grained per-primitive APIs like the Pro edition. ` +
	`All modifications are performed by reading the full design source JSON, transforming it, and writing it back ` +
	`via apply_design_source. Never assume Pro-only tools exist.`;

// 允许客户端完全不传 arguments（undefined）
const NO_ARGS = z.object({});

type Editor = Pick<typeof standalone, 'callEditor' | 'isConnected'> & { backupDir?: URL };
export function registerTools(server: McpServer, editor: Editor = standalone): void {
	const { callEditor, isConnected } = editor;
	server.registerTool(
		'get_connection_status',
		{
			description: 'Check whether the EasyEDA Standard editor bridge is connected.',
			inputSchema: NO_ARGS
		},
		async () => ({
			content: [{ type: 'text', text: isConnected()
				? 'connected: the editor extension is attached to this MCP server'
				: 'not connected: open the EasyEDA Standard editor with the MCP Bridge extension installed' }]
		})
	);

	server.registerTool(
		'get_design_source',
		{
			description: `Read the full source of the currently open design in EasyEDA Standard. ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				format: z.enum(['json', 'compress', 'svg']).default('json')
					.describe("'json' returns the structured document JSON (preferred for AI edits); 'compress' and 'svg' are alternate exports")
			})
		},
		async ({ format }) => {
			const result = await callEditor('getSource', { type: format });
			return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] };
		}
	);

	server.registerTool(
		'apply_design_source',
		{
			description: `Write a modified document source back into the editor. This is THE write path on Standard edition: ` +
				`get_design_source first, transform the JSON, then apply it here with createNew=false to edit in place. ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				source: z.string().min(1).describe('the complete document source (JSON string) after your transformation'),
				createNew: z.literal(false).default(false)
					.describe('Only false is safe. The editor may replace the current document even with createNew=true.')
			})
		},
		async ({ source, createNew }) => {
			const parse = (v: unknown) => typeof v === 'string' ? JSON.parse(v) : v as any;
			const next = JSON.parse(source);
			const read = async () => parse(await callEditor('getSource',{type:'compress'}));
			const before = await read();
			const matches = (a:any,b:any) => !!a?.head?.uuid && a.head.uuid === b?.head?.uuid &&
				String(a.head.docType) === String(b.head.docType);
			if (!matches(before,next) || !Array.isArray(before.shape))
				throw Error('Missing source or different document. No write made.');
			const dir = editor.backupDir ?? new URL('../backups/', import.meta.url);
			mkdirSync(dir,{recursive:true});
			const backup = fileURLToPath(new URL(randomUUID()+'.json',dir));
			writeFileSync(backup, JSON.stringify(before),{flag:'wx',mode:0o600});
			try {
				await callEditor('applySource', {source,createNew});
				const after = await read();
				if (!matches(before,after) || !Array.isArray(after.shape)) throw Error('Wrong or missing readback');
				if (JSON.stringify(before.shape) === JSON.stringify(after.shape) &&
					Array.isArray(next.shape) && JSON.stringify(next.shape) !== JSON.stringify(before.shape))
					throw Error('No observable shape change');
				const exactShapes = Array.isArray(next.shape) && JSON.stringify(next.shape) === JSON.stringify(after.shape);
				return {content:[{type:'text',text:JSON.stringify({backup,uuid:after.head.uuid,
					readbackShapes:after.shape.length,exactShapes,cloudSaveConfirmed:false})}]};
			} catch (error) {throw Error('Write uncertain. Inspect before retry. Backup '+backup+' / '+String(error));}
		}
	);

	// The paired extension deliberately only exposes getSource and applySource.
	if (editor === standalone) registerLegacyCommands(server);
	registerQueries(server, editor);
	registerLibrary(server, editor);
	registerPcb(server, editor);
	registerDocument(server, editor);
}

function registerLegacyCommands(server: McpServer) {
	const { callEditor } = standalone;
	server.registerTool(
		'list_selected',
		{
			description: 'Get the ids of all currently selected objects in the editor. Combine with get_design_source to locate their definitions.',
			inputSchema: NO_ARGS
		},
		async () => {
			const result = await callEditor('getSelectedIds', {});
			return { content: [{ type: 'text', text: JSON.stringify(result) }] };
		}
	);

	server.registerTool(
		'insert_shape',
		{
			description: `Insert shape objects (path, rect, pin, wire, text, etc.) into the current document. ` +
				`Pass the shape descriptor array exactly as EasyEDA source format defines it. ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				shapes: z.array(z.unknown()).min(1).describe('array of shape objects in EasyEDA source format, e.g. [{"type":"TEXT","x":100,"y":100,...}]')
			})
		},
		async ({ shapes }) => {
			const result = await callEditor('insertShape', shapes);
			return { content: [{ type: 'text', text: JSON.stringify(result) }] };
		}
	);

	server.registerTool(
		'move_objs',
		{
			description: `Move objects by a relative delta. Select-free: operates directly on ids obtained from get_design_source / list_selected. ` +
				`Coordinates are in canvas pixels; unitConvert can help (1px = 10mil = 0.254mm). ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				ids: z.array(z.string()).min(1).describe('object gIds to move'),
				dx: z.number().describe('delta x in px'),
				dy: z.number().describe('delta y in px')
			})
		},
		async ({ ids, dx, dy }) => {
			const result = await callEditor('moveObjs', { ids, dx, dy });
			return { content: [{ type: 'text', text: JSON.stringify(result) }] };
		}
	);

	server.registerTool(
		'delete_shapes',
		{
			description: `Delete objects by gId. Undoable with Ctrl+Z in the editor. ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				ids: z.array(z.string()).min(1).describe('object gIds to delete')
			})
		},
		async ({ ids }) => {
			const result = await callEditor('delete', ids);
			return { content: [{ type: 'text', text: JSON.stringify(result) }] };
		}
	);

}

function registerQueries(server: McpServer, {callEditor}: Editor) {
	server.registerTool(
		'get_document_info',
		{
			description: `Summarize the currently open document without dumping the full source: docType, canvas unit, ` +
				`component list (gId + designator + comment), net label count and bounding box. ` +
				`Use this first to orient yourself, then get_design_source only when you need full detail. ${SOURCE_TYPE_NOTE}`,
			inputSchema: NO_ARGS
		},
		async () => {
			const raw = await callEditor('getSource', { type: 'json' });
			const doc = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw));
			const docTypes: Record<string, string> = {
				'1': 'schematic', '2': 'schematic-lib', '3': 'pcb', '4': 'pcb-lib',
				'5': 'symbol', '6': 'footprint'
			};
			const components: Array<{ gId: string; designator?: string; comment?: string }> = [];
			for (const [gId, comp] of Object.entries<any>(doc.schlib ?? {})) {
				if (gId.startsWith('frame')) continue;
				const texts = Object.values<any>(comp.annotation ?? {});
				components.push({
					gId,
					designator: texts.find((t) => t.mark === 'P')?.string,
					comment: texts.find((t) => t.mark === 'N' || t.type === 'comment')?.string
				});
			}
			const netFlags = Object.entries<any>(doc.netflag ?? {}).map(([gId, nf]) => ({
				gId, net: nf.mark?.netFlagString, pin: nf.pinDot
			}));
			const info = {
				docType: docTypes[doc.head?.docType] ?? doc.head?.docType,
				editorVersion: doc.head?.editorVersion,
				uuid: doc.head?.uuid,
				canvas: { unit: doc.canvas?.unit, gridSize: doc.canvas?.gridSize, snapSize: doc.canvas?.snapSize },
				bbox: doc.BBox,
				componentCount: components.length,
				components,
				netLabels: netFlags
			};
			return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] };
		}
	);

	server.registerTool(
		'find_objects',
		{
			description: `Search the current document for objects matching a text query (case-insensitive substring) ` +
				`across designators, comments/annotations, net label names and raw shape ids. Returns gIds you can ` +
				`pass to move_objs / delete_shapes, or locate in get_design_source output for apply_design_source edits. ${SOURCE_TYPE_NOTE}`,
			inputSchema: z.object({
				query: z.string().min(1).describe('text to search, e.g. a designator "Q1", a net name "VCC" or a value "10k"')
			})
		},
		async ({ query }) => {
			const raw = await callEditor('getSource', { type: 'json' });
			const doc = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw));
			const q = query.toLowerCase();
			const hits: Array<{ where: string; gId: string; detail: string }> = [];
			const matches = (s: unknown) => typeof s === 'string' && s.toLowerCase().includes(q);
			for (const [gId, comp] of Object.entries<any>(doc.schlib ?? {})) {
				for (const [id, t] of Object.entries<any>(comp.annotation ?? {})) {
					if (matches(t.string) || matches(t.mark)) {
						hits.push({ where: `schlib/${gId}/annotation`, gId: id, detail: `${t.mark ?? ''} ${t.string ?? ''} @(${t.x},${t.y})` });
					}
				}
				for (const kind of ['pin', 'polyline', 'polygon', 'path', 'rect', 'circle', 'arc'] as const) {
					for (const [id, s] of Object.entries<any>(comp[kind] ?? {})) {
						if (matches(s.gId) || matches(s.net) || matches(s.c_para)) {
							hits.push({ where: `schlib/${gId}/${kind}`, gId: id, detail: JSON.stringify(s).slice(0, 120) });
						}
					}
				}
			}
			for (const [gId, nf] of Object.entries<any>(doc.netflag ?? {})) {
				if (matches(nf.mark?.netFlagString) || matches(gId)) {
					hits.push({ where: 'netflag', gId, detail: `net=${nf.mark?.netFlagString} pin@(${nf.pinDot?.x},${nf.pinDot?.y})` });
				}
			}
			return { content: [{ type: 'text', text: hits.length ? JSON.stringify(hits, null, 2) : `no objects match '${query}'` }] };
		}
	);

	server.registerTool(
		'unit_convert',
		{
			description: 'Convert coordinate values between units. Canvas base unit is px; 1px = 10mil = 0.254mm.',
			inputSchema: z.object({
				value: z.number().describe('value to convert'),
				from: z.enum(['px', 'mm', 'mil']).describe('source unit'),
				to: z.enum(['px', 'mm', 'mil']).describe('target unit')
			})
		},
		async ({ value, from, to }) => {
			const toMm: Record<string, number> = { px: 0.254, mil: 0.0254, mm: 1 };
			const converted = value * toMm[from] / toMm[to];
			return { content: [{ type: 'text', text: `${value} ${from} = ${converted} ${to}` }] };
		}
	);
}
