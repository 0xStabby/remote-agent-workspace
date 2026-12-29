import { test, expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { AcpConnection } from '../server/adapters/acp.js';
import { harnesses } from '../server/adapters/index.js';
import { hostSchema } from '../server/config.js';
import { historyPage } from '../server/history-pages.js';

const host = {
  id: 'lab',
  name: 'Lab',
  target: 'dev@example.org',
  acp: '/bin/agent',
  roots: ['/work'],
  knownHosts: '/keys/hosts',
};
const create = { cwd: '/work/demo', permissionMode: 'manual' };
const input = [{ type: 'text', text: 'hi' }];
const threadId = 'new';
const fixture = String.raw`
const rl=require('readline').createInterface({input:process.stdin});
function send(o){process.stdout.write(JSON.stringify({jsonrpc:'2.0',...o})+'\n')}
let approved=false,promptId,sessionId;
function update(sessionUpdate,text){send({method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}})}
rl.on('line',line=>{
const {id,method,params,result}=JSON.parse(line);
const reply=result=>send({id,result});
if(method==='initialize')return reply({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}},promptCapabilities:{image:true}}});
if(method==='session/list')return reply({sessions:[{sessionId:'saved',cwd:'/work/demo',title:'Saved'},{sessionId:'other',cwd:'/other'}]});
if(method==='session/new'||method==='session/load'){
sessionId=params.sessionId||'new';if(params.sessionId){update('user_message_chunk','older');update('agent_message_chunk','reply')}
return reply({sessionId,configOptions:[{id:'model',type:'select',category:'model',currentValue:'model-1',options:[{value:'model-1',name:'One'},{value:'model-2',name:'Two'}]}],modes:{availableModes:[{id:'default'}],currentModeId:'auto'}})}
if(method==='session/set_config_option'){
 if(params.value!=='model-2'||params.configId!=='model')process.exit(2);
 return reply({configOptions:[{id:'model',type:'select',category:'model',currentValue:params.value,options:[{value:'model-2',name:'Two'}]}]});
}
if(method==='session/set_mode'){
if(process.argv[1]==='fail')return send({id,error:{code:1,message:'private error'}});
approved=params.modeId==='default';return reply({})}
if(method==='session/prompt'){
if(!approved)process.exit(4);
promptId=id;sessionId=params.sessionId;
update('agent_message_chunk','hello ');
send({id:0,method:'session/request_permission',params:{sessionId,toolCall:{title:'Inspect',rawInput:{path:'x'}},options:[{kind:'allow_always',optionId:'always'},{kind:'reject_once',optionId:'no'},{kind:'allow_once',optionId:'yes'}]}});
return;
}
if(method==='session/cancel')return send({id:promptId,result:{stopReason:'cancelled'}});
if(id===0&&result?.outcome?.outcome==='selected'){
update('agent_message_chunk',result.outcome.optionId);send({id:promptId,result:{stopReason:'end_turn'}});return}
});
`;
function client(kind: 'claude' | 'hermes', fail = false) {
  const children: ReturnType<typeof spawn>[] = [];
  const c = new AcpConnection({ ...host, harness: kind }, kind, () => {
    const child = spawn(process.execPath, ['-e', fixture, fail ? 'fail' : 'ok'], { stdio: 'pipe' });
    children.push(child);
    return child;
  });
  return { c, children };
}
for (const kind of ['claude', 'hermes'] as const) {
  test(
    kind + ' filters sessions, restores history, streams and resolves only one-time approvals',
    async () => {
      const { c } = client(kind);
      try {
        await c.connect();
        expect(c.state).toBe('online');
        const found = await c.request('listSessions');
        expect(found.data.map((r: any) => r.id)).toEqual(['saved']);
        await expect(c.request('resumeSession', { threadId: 'other' })).rejects.toThrow();
        await c.request('resumeSession', { threadId: 'saved' });
        expect((await historyPage(c, 'saved')).data[0].items).toMatchObject([
          { type: 'userMessage' },
          { type: 'agentMessage', text: 'reply' },
        ]);
        await expect(
          c.request('createSession', { ...create, cwd: '/work/../outside' }),
        ).rejects.toThrow();
        await expect(
          c.request('createSession', { ...create, permissionMode: 'full' }),
        ).rejects.toThrow();
        await c.request('createSession', create);
        expect((await c.request('listModels', { threadId })).data.map((m: any) => m.model)).toEqual(
          ['model-1', 'model-2'],
        );
        await expect(c.request('send', { threadId, input, model: 'unknown' })).rejects.toThrow(
          /unavailable/,
        );
        const events = vi.fn();
        c.on('event', events);
        for (const decision of ['accept', 'decline', 'cancel'] as const) {
          const pending = once(c, 'request');
          const { turn } = await c.request('send', { threadId, input, model: 'model-2' });
          const [r] = await pending;
          expect(r.params.threadId).toBe(threadId);
          expect(() => c.respond({ id: r.id, epoch: 0, decision: 'accept' })).toThrow();
          await expect(c.request('send', { threadId, input })).rejects.toThrow();
          if (decision === 'cancel') await c.request('interrupt', { threadId, turnId: turn.id });
          else c.respond({ id: r.id, epoch: c.epoch, decision });
          expect(() => c.respond({ id: r.id, epoch: c.epoch, decision })).toThrow();
          await vi.waitFor(() =>
            expect(events.mock.calls.at(-1)?.[0].method).toBe('turn/completed'),
          );
          const last = (await historyPage(c, threadId)).data[0];
          expect(last.status).toBe(decision === 'cancel' ? 'interrupted' : 'completed');
          expect(last.items.at(-1)).toMatchObject({
            text: 'hello ' + (decision === 'accept' ? 'yes' : decision === 'decline' ? 'no' : ''),
          });
        }
        expect(events.mock.calls.some(([v]) => v.method === 'item/agentMessage/delta')).toBe(true);
      } finally {
        c.close();
      }
    },
  );
  test(
    kind + ' drops outstanding prompts on disconnect, rejects stale approvals and never replays',
    async () => {
      const { c, children } = client(kind);
      try {
        await c.connect();
        await c.request('createSession', create);
        const pending = once(c, 'request');
        await c.request('send', { threadId, input });
        const [r] = await pending;
        children[0].kill();
        await vi.waitFor(() => expect(c.state).toBe('offline'));
        await c.connect();
        expect(c.epoch).toBe(2);
        expect(c.requests.size).toBe(0);
        expect(() => c.respond({ id: r.id, epoch: 1, decision: 'accept' })).toThrow();
        await expect(c.request('resumeSession', { threadId })).rejects.toThrow(/Unknown/);
      } finally {
        c.close();
      }
    },
  );
  test(kind + ' refuses a failed mode switch and never sends an unchecked prompt', async () => {
    const { c } = client(kind, true);
    try {
      await c.connect();
      await expect(c.request('createSession', create)).rejects.toThrow(/Agent rejected/);
      await expect(c.request('send', { threadId, input })).rejects.toThrow(/Unknown/);
    } finally {
      c.close();
    }
  });
}
test('mixed registries keep Codex default and reject ambiguous ACP transport', () => {
  expect(harnesses.get().id).toBe('codex');
  for (const harness of ['claude', 'hermes']) {
    expect(harnesses.get(harness).operations).toContain('send');
    expect(harnesses.get(harness).operations).not.toContain('steer');
    expect(hostSchema.safeParse({ ...host, harness }).success).toBe(true);
    for (const extra of [
      { codex: '/bin/codex' },
      { agentAccess: 'allow-full' },
      { knownHosts: undefined },
      { proxySudo: true },
    ])
      expect(hostSchema.safeParse({ ...host, harness, ...extra }).success).toBe(false);
  }
});
