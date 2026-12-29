import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { quote, sshArgs, type Host } from './rpc.js';

// Old daemons omit pre-turn compaction from their public item stream. Read only
// the matching diagnostic span on the host; never return log/message contents.
export const compressionProbe = String.raw`
import json,sqlite3,sys,time,urllib.parse
q=json.load(sys.stdin)
out=False
try:
 c=sqlite3.connect('file:'+urllib.parse.quote(q['database'])+'?mode=ro',uri=True,timeout=0.2)
 c.execute('PRAGMA query_only=ON')
 deadline=time.monotonic()+0.3
 c.set_progress_handler(lambda: int(time.monotonic()>deadline),1000)
 rows=c.execute('SELECT ts,feedback_log_body FROM logs WHERE thread_id=? AND ts>=? ORDER BY ts DESC,ts_nanos DESC,id DESC LIMIT 100',(q['threadId'],int(time.time())-90))
 for ts,body in rows:
  body=body or ''
  if 'turn.id='+q['turnId'] not in body:continue
  if ':run_turn:' not in body:continue
  out='run_auto_compact{' in body and 'phase=PreTurn' in body
  break
 c.close()
except Exception:pass
print(json.dumps({'compacting':out}))
`;
export function probeCompression(host: Host, threadId: string, turnId: string): Promise<boolean> {
  // The configured control socket identifies this daemon's Codex home.
  if (!host.socket) return Promise.resolve(false);
  const database = resolve(dirname(host.socket), '..', 'logs_2.sqlite');
  return new Promise((resolve) => {
    const child = execFile(
      'ssh',
      [...sshArgs(host), `python3 -c ${quote(compressionProbe)}`],
      { timeout: 1800, maxBuffer: 1024 },
      (error, stdout) => {
        try {
          resolve(!error && JSON.parse(stdout).compacting === true);
        } catch {
          resolve(false);
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ database, threadId, turnId }));
  });
}
export async function compressionHistory(
  host: Host,
  threadId: string,
  page: any,
  probe = probeCompression,
) {
  const active = page.data.find((t: any) => t.status === 'inProgress' && t.items.length === 0);
  const compacting = active ? await probe(host, threadId, active.id) : false;
  return {
    ...page,
    data: page.data.map((t: any) => ({
      ...t,
      activity:
        compacting && t.id === active.id ? { kind: 'compacting', checkedAt: Date.now() } : null,
    })),
  };
}
