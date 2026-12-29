import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { quote, sshArgs, type Host } from './rpc.js';

// Return timing metadata only. Codex remains the owner of all transcript data.
export const timingProbe = String.raw`
import json,sqlite3,sys,os,urllib.parse
q=json.load(sys.stdin)
out={}
try:
 home=os.path.realpath(q['home'])
 c=sqlite3.connect('file:'+urllib.parse.quote(os.path.join(home,'state_5.sqlite'))+'?mode=ro',uri=True,timeout=0.2)
 c.execute('PRAGMA query_only=ON')
 row=c.execute('SELECT rollout_path FROM threads WHERE id=?',(q['threadId'],)).fetchone()
 c.close()
 path=os.path.realpath(row[0]) if row else ''
 if path and any(os.path.commonpath([path,os.path.join(home,d)])==os.path.join(home,d) for d in ['sessions','archived_sessions']):
  wanted={t['id']:set(t['items']) for t in q['turns']}
  with open(path,'rb') as f:
   # Bound work on very large conversations; missing timing is left unknown.
   size=os.fstat(f.fileno()).st_size
   start=max(0,size-32*1024*1024)
   f.seek(start)
   if start:f.readline()
   for line in f:
    try:
     event=json.loads(line)
     p=event.get('payload',{})
     turn=p.get('turn_id')
     if event.get('type')!='event_msg' or p.get('type')!='item_completed' or turn not in wanted:continue
     item=p.get('item',{}).get('id')
     if item not in wanted[turn]:continue
     timing={k:p[v] for k,v in [('startedAtMs','started_at_ms'),('completedAtMs','completed_at_ms')] if isinstance(p.get(v),(int,float)) and not isinstance(p[v],bool) and p[v]>=0}
     if timing:out.setdefault(turn,{})[item]=timing
    except (ValueError,TypeError):pass
except Exception:pass
print(json.dumps(out,allow_nan=False))
`;
export function probeItemTiming(
  host: Host,
  threadId: string,
  turns: any[],
): Promise<Record<string, any>> {
  const socket = host.socket;
  if (!socket) return Promise.resolve({});
  return new Promise((resolveResult) => {
    const child = execFile(
      'ssh',
      [...sshArgs(host), `python3 -c ${quote(timingProbe)}`],
      { timeout: 2500, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        try {
          resolveResult(!error ? JSON.parse(stdout) : {});
        } catch {
          resolveResult({});
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(
      JSON.stringify({
        home: resolve(dirname(socket), '..'),
        threadId,
        turns: turns.map((t) => ({ id: t.id, items: (t.items || []).map((i: any) => i.id) })),
      }),
    );
  });
}
export async function itemTimingHistory(
  host: Host,
  threadId: string,
  page: any,
  probe = probeItemTiming,
) {
  if (!page?.data?.some((t: any) => t.items?.length)) return page;
  const timings = await probe(host, threadId, page.data);
  return {
    ...page,
    data: page.data.map((t: any) => (timings[t.id] ? { ...t, itemTimings: timings[t.id] } : t)),
  };
}
