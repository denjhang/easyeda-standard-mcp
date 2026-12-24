/** Review compressed Standard records at their electrical anchors, never by label text position. */
type Point = {
  x: number; y: number; pins: string[]; names: string[]; edges: Set<Point>;
  crosses: number; dots: number; midWire: boolean;
};

function visibleCross(path: string, p: Point) {
  // Standard O uses two absolute diagonal strokes. Unknown variants need review.
  const n = path.match(/-?(?:\d+\.?\d*|\.\d+)/g)?.map(Number);
  if (!n || n.length !== 8 || !/^M[^a-z]*L[^a-z]*M[^a-z]*L[^a-z]*$/i.test(path)
      || /[ml]/.test(path)) return false;
  const centered = (i: number) => Math.abs(n[i]+n[i+2]-2*p.x)<0.01
    && Math.abs(n[i+1]+n[i+3]-2*p.y)<0.01;
  const slope = (i: number) => (n[i+2]-n[i])*(n[i+3]-n[i+1]);
  return centered(0) && centered(4) && slope(0)*slope(4)<0;
}

export function auditSheet(shapes: unknown, limit=100) {
  if (!Array.isArray(shapes)) throw Error('Expected compressed shape array');
  const points = new Map<string,Point>();
  const segments: [Point,Point][] = [];
  const counts: Record<string,number> = {};
  const issues: {code:string; x?:number; y?:number; pins?:string[]; names?:string[]; record?:number}[] = [];
  let total = 0, pins = 0;
  function report(code:string, p?:Point, record?:number) {
    total++;
    counts[code] = (counts[code] ?? 0)+1;
    if (issues.length < limit) issues.push({code,record,x:p?.x,y:p?.y,pins:p?.pins,names:p?.names});
  }
  function at(x:string,y:string): Point {
    if (!x?.trim() || !y?.trim() || !Number.isFinite(+x) || !Number.isFinite(+y))
      throw Error('Invalid anchor');
    const key = [+x,+y].join(',');
    if (!points.has(key)) points.set(key,{x:+x,y:+y,pins:[],names:[],edges:new Set(),
      crosses:0,dots:0,midWire:false});
    return points.get(key)!;
  }
  for (const [index,shape] of shapes.entries()) {
    if (typeof shape !== 'string') throw Error('Expected compressed records');
    const f = shape.split('~');
    try {
      if (f[0]==='LIB') {
        if (shape.includes('frame_title') || f[6]?.startsWith('frame_lib')) continue;
        const parts = shape.split('#@$').slice(1);
        const ref = parts.find(s=>s.startsWith('T~P~'))?.split('~')[12] || '?';
        for (const part of parts) if (part.startsWith('P~')) {
          const groups = part.split('^^');
          const dot = groups[1]?.split('~');
          const number = groups[4]?.split('~')[4] || part.split('~')[3];
          at(dot?.[0],dot?.[1]).pins.push(ref+'-'+number);
          pins++;
        }
      } else if (f[0]==='F') {
        const groups = shape.split('^^');
        const [x,y] = groups[1].split('~');
        const name = groups[2].split('~')[0];
        if (!name.trim()) throw Error('Empty flag');
        at(x,y).names.push(name);
      } else if (f[0]==='N') {
        // Only F syntax was verified on the reference editor.
        report('reviewNetLabel',at(f[1],f[2]),index);
      } else if (f[0]==='W') {
        const coords = f[1].trim().split(/\s+/);
        if (coords.length<4 || coords.length%2) throw Error('Bad polyline');
        let a = at(coords[0],coords[1]);
        for (let j=2;j<coords.length;j+=2) {
          const b = at(coords[j],coords[j+1]);
          if (a===b) report('zeroLengthWire',a);
          else {
            a.edges.add(b); b.edges.add(a);
            segments.push([a,b]);
          }
          a=b;
        }
      } else if (f[0]==='J') {
        const p=at(f[1],f[2]);
        p.dots++;
        if (!(+f[3]>0)) report('invalidJunction',p);
      } else if (f[0]==='O') {
        const p=at(f[1],f[2]);
        p.crosses++;
        if (!visibleCross(f[4] || '',p) || f[5]?.toLowerCase()!=='#33cc33') report('reviewCrossStyle',p);
      }
    } catch {
      report('unparsedRecord',undefined,index);
    }
  }
  // A tap on a through wire is not evidence that the editor split it.
  // Only test existing anchors. Bare crossing segments create no implicit node.
  for (const [a,b] of segments) {
    const minX=Math.min(a.x,b.x), maxX=Math.max(a.x,b.x);
    const minY=Math.min(a.y,b.y), maxY=Math.max(a.y,b.y);
    for (const p of points.values()) {
      if (p===a || p===b || p.x<minX || p.x>maxX || p.y<minY || p.y>maxY) continue;
      if (Math.abs((p.x-a.x)*(b.y-a.y)-(p.y-a.y)*(b.x-a.x))<1e-7) p.midWire=true;
    }
  }
  for (const p of points.values()) {
    const degree = p.edges.size+p.pins.length+p.names.length;
    if (p.midWire) report('unsplitTap',p);
    if (new Set(p.names).size>1) report('conflictingLabels',p);
    if (p.dots>1) report('duplicateJunction',p);
    if (degree>=3 && !p.dots) report('missingJunction',p);
    if (p.crosses && (p.crosses!==1 || p.pins.length!==1 || degree!==1 || p.midWire || p.dots))
      report('invalidNC',p);
    if (degree===1 && !p.crosses && !p.midWire)
      report(p.pins.length?'barePin':p.names.length?'looseLabel':'openWire',p);
  }
  return {scope:'Single sheet geometry only. Check native project nets separately.',
    pins,segments:segments.length,total,counts,issues,truncated:total>issues.length};
}
