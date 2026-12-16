import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Bridge } from './bridge.js';
import { doctor } from './tools/doctor.js';
import { registerExports } from './tools/export-sheet.js';
import { registerNative } from './tools/native.js';
import { listComponentsText } from './tools/list-components.js';
import { listNetsText, traceNetText } from './tools/nets.js';
import { getComponentText } from './tools/component.js';
import { getBomText } from './tools/bom.js';
import { BackupStore } from './backup.js';
import { editComponents, restoreBackup, listBackupsText } from './tools/edit-components.js';
import { connectPins, addComponent, drawBoxTool, moveComponentTool } from './tools/build.js';
import { docKind, collectionCounts, approxBytes, documentId } from './model/document.js';
import type { StdDocument } from './model/types.js';


export function createMcp(bridge: Bridge, root: string) {
const backups = new BackupStore(root);
const server = new McpServer({ name: 'easyeda-std-mcp', version: '0.1.0' });
registerExports(server, bridge, root);
registerNative(server, bridge, root);

/** Shared guard: every document-reading tool needs the same three checks. */
async function withDocument<T>(fn: (doc: StdDocument) => T | Promise<T>): Promise<string> {
  if (bridge.listenError) {
    return `Bridge server is not listening: ${bridge.listenError}\nRun easyeda_doctor for details.`;
  }
  if (bridge.state !== 'connected') {
    return (
      'No EasyEDA editor is attached.\n\n' +
      'In EasyEDA (Standard): Advanced -> Extensions -> Run Script... ->\n' +
      '"Load from js file..." -> local/connect.js -> Run\n\n' +
      'Run easyeda_doctor for a full diagnosis.'
    );
  }
  let doc: StdDocument | null;
  try {
    doc = (await bridge.getSource()) as StdDocument | null;
  } catch (e) {
    return `Failed to read the document from the editor: ${String(e)}\nRun easyeda_doctor.`;
  }
  if (!doc) {
    return 'The editor is attached but no document is open. Open a schematic or PCB and try again.';
  }
  const out = await fn(doc);
  return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
}

server.registerTool(
  'easyeda_doctor',
  {
    title: 'Diagnose the EasyEDA bridge',
    description:
      'Check the EasyEDA Std bridge end to end: is the server listening, is the editor ' +
      'attached, is a document open. Run this first in any session, and whenever another ' +
      'EasyEDA tool reports a problem.',
    inputSchema: {},
  },
  async () => ({ content: [{ type: 'text', text: await doctor(bridge) }] }),
);

server.registerTool(
  'easyeda_get_context',
  {
    title: 'Summarise the open document',
    description:
      'Cheap orientation call: document type, approximate size, and the top-level ' +
      'collections with object counts. Use before heavier tools to see what is open.',
    inputSchema: {},
  },
  async () => ({
    content: [
      {
        type: 'text',
        text: await withDocument((doc) => {
          const bytes = approxBytes(doc);
          const counts = collectionCounts(doc).filter((c) => c.count > 0);
          const lines = [
            `Document type: ${docKind(doc)}`,
            `Document id: ${documentId(doc) ?? '(unknown)'}`,
            `Approximate size: ${(bytes / 1024).toFixed(0)} KB`,
            '',
            'Collections:',
            ...counts.map((c) => `  ${c.name.padEnd(16)} ${c.count}`),
          ];
          return lines.join('\n');
        }),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_list_components',
  {
    title: 'List schematic components',
    description:
      'List components in the open schematic: designator, name, footprint, LCSC part ' +
      'number and pin count. Supports a substring filter across all those fields.',
    inputSchema: {
      filter: z
        .string()
        .optional()
        .describe('Case-insensitive substring matched against designator, name, footprint, manufacturer and part numbers'),
      limit: z.number().int().positive().optional().describe('Maximum rows to return (default 200)'),
    },
  },
  async ({ filter, limit }) => ({
    content: [
      { type: 'text', text: await withDocument((doc) => listComponentsText(doc, { filter, limit })) },
    ],
  }),
);

server.registerTool(
  'easyeda_list_nets',
  {
    title: 'List nets',
    description:
      'List nets in the open schematic with their connection counts. Nets are derived from ' +
      'schematic geometry (EasyEDA Std stores no explicit netlist), so unnamed local nets ' +
      'appear alongside named ones.',
    inputSchema: {
      filter: z.string().optional().describe('Case-insensitive substring matched against the net name'),
      namedOnly: z.boolean().optional().describe('Show only nets that carry a net label (e.g. GND, VDD)'),
      includeUnconnected: z
        .boolean()
        .optional()
        .describe('Include single-pin groups, i.e. pins connected to nothing (hidden by default)'),
      limit: z.number().int().positive().optional().describe('Maximum rows (default 100)'),
    },
  },
  async ({ filter, namedOnly, limit, includeUnconnected }) => ({
    content: [
      { type: 'text', text: await withDocument((doc) => listNetsText(doc, { filter, namedOnly, limit, includeUnconnected })) },
    ],
  }),
);

server.registerTool(
  'easyeda_trace_net',
  {
    title: 'Trace a net',
    description:
      'Given a net name (e.g. "GND") or a synthesised id for an unnamed net (e.g. "N$7"), ' +
      'list every pin on that net with its owning component.',
    inputSchema: {
      net: z.string().describe('Net name or synthesised id'),
    },
  },
  async ({ net }) => ({
    content: [{ type: 'text', text: await withDocument((doc) => traceNetText(doc, net)) }],
  }),
);

server.registerTool(
  'easyeda_get_component',
  {
    title: 'Get component detail',
    description:
      'Full detail for one component by designator: part identity, supplier part numbers, ' +
      'and every pin with the net it connects to.',
    inputSchema: {
      designator: z.string().describe('Component designator, e.g. "U1" or "R12"'),
    },
  },
  async ({ designator }) => ({
    content: [{ type: 'text', text: await withDocument((doc) => getComponentText(doc, designator)) }],
  }),
);

server.registerTool(
  'easyeda_get_bom',
  {
    title: 'Get grouped BOM',
    description:
      'Bill of materials for the open schematic, grouped by part identity and footprint, ' +
      'with quantities, designators and supplier part numbers. Components marked ' +
      'add_into_bom=no are excluded and reported.',
    inputSchema: {
      limit: z.number().int().positive().optional().describe('Maximum BOM lines (default 200)'),
    },
  },
  async ({ limit }) => ({
    content: [{ type: 'text', text: await withDocument((doc) => getBomText(doc, { limit })) }],
  }),
);

/* ---------------------------------------------------------------------------
 * Write tools (Phase 2).
 *
 * These modify the LIVE document. There is no sandbox: `applySource` overwrites
 * whatever is open, and `createNew: true` does NOT open a new tab despite being
 * documented that way. So every write previews by default, snapshots first, and
 * verifies + rolls back afterwards.
 * ------------------------------------------------------------------------- */

server.registerTool(
  'easyeda_edit_components',
  {
    title: 'Edit component fields',
    description:
      'Change a field on one or more components (value, designator, footprint, LCSC part, ' +
      'manufacturer, manufacturer part). PREVIEWS BY DEFAULT — shows exactly what would ' +
      'change and writes nothing until called again with apply: true. Writes go to the live ' +
      'document; a restore point is saved first and the result is verified afterwards.',
    inputSchema: {
      field: z
        .enum(['value', 'designator', 'footprint', 'lcsc', 'manufacturer', 'manufacturerPart'])
        .describe('Which field to set'),
      value: z.string().describe('The new value'),
      designators: z.array(z.string()).optional().describe('Exact designators to edit, e.g. ["R1","R2"]'),
      filter: z.string().optional().describe('Alternative to designators: edit everything matching this substring'),
      apply: z
        .boolean()
        .optional()
        .describe('false/omitted = preview only. true = actually write to the live document.'),
    },
  },
  async ({ field, value, designators, filter, apply }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await editComponents(bridge, backups, { field, value, designators, filter, apply }),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_list_backups',
  {
    title: 'List restore points',
    description:
      'List document snapshots taken before each write, newest first. Use with ' +
      'easyeda_restore_backup to undo a write.',
    inputSchema: {},
  },
  async () => ({ content: [{ type: 'text', text: listBackupsText(backups) }] }),
);

server.registerTool(
  'easyeda_restore_backup',
  {
    title: 'Restore a snapshot',
    description:
      'Write a previously saved restore point back to the live document, undoing changes ' +
      'made since. Takes a snapshot of the current state first, so a restore is itself undoable.',
    inputSchema: {
      id: z.string().describe('Restore point id from easyeda_list_backups'),
    },
  },
  async ({ id }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await restoreBackup(bridge, backups, id),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_connect_pins',
  {
    title: 'Connect two pins with a wire',
    description:
      'Draw a wire between two pins, creating or extending a net. Routes a straight run, or ' +
      'a single right-angle corner when the pins do not share a row or column. Refuses ' +
      'anything it cannot route cleanly rather than guessing. PREVIEWS BY DEFAULT.',
    inputSchema: {
      fromDesignator: z.string().describe('First component, e.g. "U1"'),
      fromPin: z.string().describe('First pin number, e.g. "3"'),
      toDesignator: z.string().describe('Second component, e.g. "R2"'),
      toPin: z.string().describe('Second pin number, e.g. "1"'),
      apply: z.boolean().optional().describe('false/omitted = preview only. true = draw the wire.'),
      expectDocument: z.string().optional().describe('Document id from easyeda_get_context; refuses if the editor has switched boards'),
    },
  },
  async ({ fromDesignator, fromPin, toDesignator, toPin, apply, expectDocument }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await connectPins(bridge, backups, { fromDesignator, fromPin, toDesignator, toPin, apply, expectDocument }),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_add_component',
  {
    title: 'Add a component',
    description:
      'Place a new component by duplicating one already in the schematic, at an offset. The ' +
      'copy keeps the source part\'s symbol, pins and part numbers, gets the next free ' +
      'designator, and is placed unconnected — wire it with easyeda_connect_pins. ' +
      'PREVIEWS BY DEFAULT.',
    inputSchema: {
      copyOf: z.string().describe('Designator of an existing component to copy, e.g. "C1"'),
      designator: z.string().optional().describe('Designator for the new part (default: next free in the series)'),
      dx: z.number().optional().describe('Horizontal offset in EasyEDA internal units (default 100)'),
      dy: z.number().optional().describe('Vertical offset in EasyEDA internal units (default 0)'),
      apply: z.boolean().optional().describe('false/omitted = preview only. true = place it.'),
      expectDocument: z.string().optional().describe('Document id from easyeda_get_context; refuses if the editor has switched boards'),
    },
  },
  async ({ copyOf, designator, dx, dy, apply, expectDocument }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await addComponent(bridge, backups, { copyOf, designator, dx, dy, apply, expectDocument }),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_draw_box',
  {
    title: 'Draw a box and label',
    description:
      'Draw a rectangle on the schematic, optionally with a text label, to mark out a ' +
      'functional block. Give `designators` to wrap a group of components automatically, ' +
      'or explicit x/y/width/height. Boxes and labels are documentation only and carry no ' +
      'connectivity. PREVIEWS BY DEFAULT.',
    inputSchema: {
      designators: z.array(z.string()).optional().describe('Components to enclose, e.g. ["U2","U3","U4"]'),
      label: z.string().optional().describe('Text label drawn above the box'),
      padding: z.number().optional().describe('Space between the components and the box (default 40)'),
      x: z.number().optional().describe('Explicit box position instead of designators'),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      apply: z.boolean().optional().describe('false/omitted = preview only. true = draw it.'),
      expectDocument: z.string().optional().describe('Document id from easyeda_get_context; refuses if the editor has switched boards'),
    },
  },
  async ({ designators, label, padding, x, y, width, height, apply, expectDocument }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await drawBoxTool(bridge, backups, { designators, label, padding, x, y, width, height, apply, expectDocument }),
      },
    ],
  }),
);

server.registerTool(
  'easyeda_move_component',
  {
    title: 'Move a component',
    description:
      'Move a component by an offset, dragging any attached wire endpoints with it so its ' +
      'nets survive. Refuses a move that would land a pin on other geometry. Wires may end ' +
      'up diagonal rather than neatly re-routed. PREVIEWS BY DEFAULT.',
    inputSchema: {
      designator: z.string().describe('Component to move, e.g. "U3"'),
      dx: z.number().describe('Horizontal offset in EasyEDA internal units'),
      dy: z.number().describe('Vertical offset (negative is up)'),
      apply: z.boolean().optional().describe('false/omitted = preview only. true = move it.'),
      expectDocument: z.string().optional().describe('Document id from easyeda_get_context; refuses if the editor has switched boards'),
    },
  },
  async ({ designator, dx, dy, apply, expectDocument }) => ({
    content: [
      {
        type: 'text',
        text:
          bridge.state !== 'connected'
            ? 'No EasyEDA editor is attached. Run easyeda_doctor.'
            : await moveComponentTool(bridge, backups, { designator, dx, dy, apply, expectDocument }),
      },
    ],
  }),
);

return server;
}
