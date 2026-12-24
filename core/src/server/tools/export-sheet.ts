import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Bridge } from '../bridge.js';
import type { StdDocument } from '../model/types.js';
import { buildBom } from './bom.js';
import { buildNetlist } from '../model/nets.js';
import { auditSheet } from '../model/sheet-audit.js';
import { listComponents } from '../model/components.js';

type Reader = Pick<Bridge, 'call'>;
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const text = (value: unknown) => ({content: [{type: 'text' as const, text: JSON.stringify(value)}]});
const uuid = z.string().regex(/^[a-f0-9]{32}$/i);

async function read(bridge: Reader, type: 'compress' | 'svg' | 'json') {
  const reply = await bridge.call('getSource', {type});
  if (!reply.ok || !reply.result) throw Error(reply.error || 'No active source for ' + type);
  return reply.result;
}

function parse(value: unknown, expected?: string) {
  const doc: StdDocument = typeof value === 'string' ? JSON.parse(value) : value;
  if (String(doc?.head?.docType) !== '1') throw Error('Expected an active schematic');
  const id = uuid.parse(doc.head?.uuid);
  if (expected && expected !== id) throw Error('Active sheet UUID mismatch');
  return {doc, id};
}

export async function exportSheet(bridge: Reader, root: string, expected?: string) {
  const first = await read(bridge, 'compress');
  const {doc, id} = parse(first, expected);
  if (!Array.isArray(doc.shape)) throw Error('Missing compressed shapes');
  const source = typeof first === 'string' ? first : JSON.stringify(first);
  const expanded = parse(await read(bridge, 'json'), id).doc;
  const svg = await read(bridge, 'svg');
  if (typeof svg !== 'string' || !/^\s*<svg\b/.test(svg) || !/<\/svg>\s*$/.test(svg))
    throw Error('Invalid editor SVG');
  const last = parse(await read(bridge, 'compress'), id).doc;
  if (JSON.stringify(doc) !== JSON.stringify(last)) throw Error('Sheet changed during capture');
  const bom = buildBom(expanded);
  const netlist = buildNetlist(expanded);
  const meta = {
    scope: 'active-sheet', uuid: id, editorVersion: doc.head?.editorVersion,
    shapes: doc.shape.length, components: listComponents(expanded).length,
    bomLines: bom.lines.length, nets: netlist.nets.length, diagnostics: netlist.diagnostics,
    native: ['sheet.json', 'sheet.svg'], derived: ['bom.json', 'nets.json'],
  };
  const files = {'sheet.json': source, 'sheet.svg': svg,
    'bom.json': JSON.stringify(bom, null, 2), 'nets.json': JSON.stringify(netlist, null, 2)};
  const base = join(root, 'local', 'exports');
  mkdirSync(base, {recursive:true});
  const directory = mkdtempSync(join(base, id + '-'));
  try {
    const sha256: Record<string,string> = {};
    for (const [name, data] of Object.entries(files)) {
      const file = join(directory, name);
      writeFileSync(file, data, {flag:'wx', mode:0o600});
      if (readFileSync(file, 'utf8') !== data) throw Error('Readback failed for ' + name);
      sha256[name] = hash(data);
    }
    const manifest = {...meta, sha256};
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2), {flag:'wx', mode:0o600});
    return {directory, ...manifest};
  } catch (error) {
    rmSync(directory, {recursive:true, force:true});
    throw error;
  }
}

// Fixed, non-interactive probes. Never accept a command name, a script or a file path from callers.
export async function probeExports(bridge: Reader) {
  const {doc,id} = parse(await read(bridge, 'compress'));
  async function probe(method: string, args: Record<string, unknown>) {
    try {
      const reply = await bridge.call(method, args, 5000);
      if (!reply.ok) return {accepted:false, reason:reply.error};
      if (method === 'doCommand') return {accepted:true, executed:false};
      const data = typeof reply.result === 'string' ? JSON.parse(reply.result) : reply.result;
      const pages = (data as {schematics?: {uuid:string}[]})?.schematics;
      if (!Array.isArray(pages) || !pages.some(p => p.uuid === id))
        throw Error('Project read did not match active sheet');
      return {accepted:true, pages:pages.length};
    } catch (e) {
      return {accepted:false, reason:String(e).replace(/^(Error: )+/, '')};
    }
  }
  const project = await probe('getActiveProjectSchCompressStr', {uuid:true});
  // Empty options have no cmd. Testing transport only, without opening any editor menu.
  const dispatch = await probe('doCommand', {});
  parse(await read(bridge, 'compress'), id);
  return {uuid:id, version:doc.head?.editorVersion, getSource:true, project, dispatch, menuExecuted:false};
}

const indexSchema = z.object({
  version:z.string(), apis:z.array(z.string()),
  entries:z.array(z.object({command:z.string(), route:z.enum(['direct','parameterized','unresolved'])})),
});

export async function menuInfo(bridge: Reader, root: string, query: string, offset: number, limit: number) {
  const path = join(root,'local','menu-index.json');
  if (!existsSync(path)) throw Error('No offline index. Run server/analyze-menus.mjs with local editor assets.');
  const index = indexSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const transport = await probeExports(bridge);
  if (transport.version !== index.version) throw Error('Menu index does not match active editor version');
  const matching = (s:string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const commands = index.entries.filter(e => matching(e.command));
  const apis = index.apis.filter(matching);
  return {
    version:index.version, transport, scope:'Static discovery only. Query text is never dispatched.',
    commandCount:commands.length, commands:commands.slice(offset,offset+limit),
    apiCount:apis.length, apis:apis.slice(offset,offset+limit),
  };
}

export function registerExports(server: McpServer, bridge: Reader, root: string) {
  server.registerTool('lceda_check_sheet_wiring', {
    description: 'Read-only Standard sheet review: physical pins, loose wire ends, flag conflicts, unsplit taps, junctions and NC crosses. Not project ERC.',
    inputSchema: {expectDocument: uuid, limit:z.number().int().min(1).max(500).default(100)},
    annotations: {readOnlyHint: true},
  }, async ({expectDocument,limit}) => {
    const {doc,id} = parse(await read(bridge,'compress'),expectDocument);
    return text({uuid:id,...auditSheet(doc.shape,limit)});
  });
  server.registerTool('lceda_menu_info', {
    description: 'Search a version-matched offline editor menu/API index. Probe current transport only. Does not run matching commands.',
    inputSchema: {query:z.string().max(96).default(''), offset:z.number().int().min(0).default(0),
      limit:z.number().int().min(1).max(60).default(20)},
  }, async ({query, offset, limit}) => text(await menuInfo(bridge,root,query,offset,limit)));
  server.registerTool('lceda_probe_exports', {
    description: 'Check active sheet, whole-project read and empty command dispatch. Does not execute menu actions.',
    inputSchema: {},
  }, async () => text(await probeExports(bridge)));
  server.registerTool('lceda_export_sheet', {
    description: 'Save active sheet JSON and SVG plus derived sheet-only BOM and nets locally. No project PDF or Protel export.',
    inputSchema: {expectDocument: uuid.optional()},
  }, async ({expectDocument}) => text(await exportSheet(bridge, root, expectDocument)));
}
