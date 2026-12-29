import { MessageLinks } from './LinkPreviews';
import { TurnWork } from './TurnWork';
import { toolSummary, toolItemLabel } from '../lib/tool-summary';
import { ChatMarkdown, Message, Activity, Transcript as ChatTranscript } from '../ai-chat';
import { Timing } from './Timing';
import { artifactUrl, conversationFileHref, localFileLink } from '../lib/artifacts';
import { FileChanges } from './FileChanges';
import { GeneratedImage } from './GeneratedImage';
import React, { useState, useRef } from 'react';
import { CheckCircle2, OctagonX, PauseCircle, Pencil } from 'lucide-react';
import { defaultUrlTransform, type Components } from 'react-markdown';

import { progressSummary } from '../lib/reply-activity';
import { WebLinks, remarkCodeLinks } from './ConversationLinks';
import { ActivityImage } from './ActivityImage';
import type { Attachment } from '../lib/attachments';
import type { Turn } from '../lib/types';
function UserMessageText({ text }: { text: string }) {
  const match =
    /^Attached video: (.+) \(([0-9.]+) seconds\)\. \[Download original video\]\((\/api\/videos\/[a-f0-9-]{36}\/original)\)\. Original file on this conversation's VM: /.exec(
      text,
    );
  if (match) {
    let name = match[1];
    try {
      const parsed = JSON.parse(name);
      if (typeof parsed === 'string') name = parsed;
    } catch {}
    return (
      <div className="videoMessage">
        <strong>{name}</strong>
        <p>{Math.round(Number(match[2]))} seconds · 12 timestamped visual samples</p>
        <a href={match[3]} download>
          Download original video
        </a>
        <p className="muted">
          {text.includes('NOT been transcribed')
            ? 'Audio is retained in the original; it has not been transcribed.'
            : 'No audio detected.'}
        </p>
      </div>
    );
  }
  return (
    <p>
      <WebLinks text={text} />
    </p>
  );
}
function replyComponents(host: string): Components {
  const viewer = artifactUrl(host, '');
  function imageSource(href?: string) {
    if (!href?.startsWith(viewer)) return;
    const path = new URLSearchParams(href.slice(href.indexOf('?') + 1).split('#')[0]).get('path');
    if (path && /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(path))
      return '/api/artifacts/content?' + new URLSearchParams({ host, path });
  }
  return {
    img: ({ src, alt }) => {
      const source = imageSource(src);
      return source ? (
        <img className="replyImage" src={source} alt={alt || 'Image'} loading="lazy" />
      ) : null;
    },
    a: ({ children, href, node }) => {
      if (!href) return <>{children}</>;
      const source = imageSource(href),
        hasImage = node?.children.some(
          (child) => child.type === 'element' && child.tagName === 'img',
        );
      return (
        <a href={source || href} target="_blank" rel="noreferrer">
          {source && !hasImage && <img className="replyImage" src={source} alt="" loading="lazy" />}
          {children}
        </a>
      );
    },
  };
}
function ReplyMarkdown({ text, host, cwd }: { text: string; host: string; cwd?: string }) {
  // Changing renderer identity unmounts loaded images and collapses the transcript.
  const components = React.useMemo(() => replyComponents(host), [host]);
  function resolve(url: string) {
    if (/^sandbox:\/(?!\/)/i.test(url)) {
      const file = localFileLink(url.slice('sandbox:'.length), '/');
      return file ? artifactUrl(host, file.path, file.hash) : '';
    }
    return conversationFileHref(defaultUrlTransform(url), host, cwd) || '';
  }
  return (
    <MessageLinks text={text} host={host}>
      <ChatMarkdown
        remarkPlugins={[remarkCodeLinks]}
        urlTransform={resolve}
        components={components}
      >
        {text}
      </ChatMarkdown>
    </MessageLinks>
  );
}
function Content({
  item,
  host,
  cwd,
  onInspect,
}: {
  item: any;
  host: string;
  cwd?: string;
  onInspect?: () => void;
}) {
  if (item.type === 'fileChange')
    return (
      <details>
        <summary>
          Changed {item.changes?.length || 0} {(item.changes?.length || 0) === 1 ? 'file' : 'files'}{' '}
          · {item.status}
        </summary>
        <FileChanges changes={item.changes || []} status={item.status} onInspect={onInspect} />
      </details>
    );
  if (item.type === 'imageGeneration')
    return <GeneratedImage key={item.id + item.status} item={item} host={host} />;
  if (item.type === 'imageView' && typeof item.path === 'string')
    return <ActivityImage key={host + item.path} host={host} path={item.path} />;
  if (item.type === 'agentMessage' || item.type === 'plan')
    return <ReplyMarkdown text={item.text || ''} host={host} cwd={cwd} />;
  if (item.type === 'userMessage')
    return (
      <MessageLinks text={(item.content || []).map((x: any) => x.text || '').join('\n')}>
        {item.content?.map((x: any, i: number) =>
          x.text ? (
            <UserMessageText key={i} text={x.text} />
          ) : x.type === 'image' && x.url?.startsWith('data:image/') ? (
            <img key={i} src={x.url} alt="Attached image" />
          ) : null,
        )}
      </MessageLinks>
    );
  if (item.type === 'reasoning')
    return (
      <details>
        <summary>Progress summary</summary>
        <pre>{progressSummary(item)}</pre>
      </details>
    );
  return (
    <details>
      <summary>
        <span className="toolStepLabel">{toolItemLabel(item)}</span>{' '}
        {item.status && <span className="muted">{item.status}</span>}
      </summary>
      <pre>{item.aggregatedOutput || JSON.stringify(item, null, 2)}</pre>
    </details>
  );
}
export type MessageEdit = { turnId: string; text: string; images: Attachment[] };
function editableMessage(turn: Turn, item: any): MessageEdit | null {
  if (
    item.type !== 'userMessage' ||
    turn.items.find((i) => i.type === 'userMessage')?.id !== item.id
  )
    return null;
  const content = item.content || [];
  if (
    !content.length ||
    content.some(
      (c: any) => c.type !== 'text' && (c.type !== 'image' || !c.url?.startsWith('data:image/')),
    )
  )
    return null;
  return {
    turnId: turn.id,
    text: content
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n'),
    images: content
      .filter((c: any) => c.type === 'image')
      .map((c: any, i: number) => ({
        id: item.id + ':' + i,
        name: 'Attached image',
        url: c.url,
        size: Math.floor((c.url.split(',')[1].length * 3) / 4),
      })),
  };
}
export function Transcript({
  agent = 'Codex',
  goalActive = false,
  turns,
  host,
  cwd,
  onShowEarlier,
  onEdit,
  editDisabled = false,
  omitLiveReasoning = false,
  observedStart,
  ownerWindow = window,
}: {
  agent?: string;
  goalActive?: boolean;
  turns: Turn[];
  host: string;
  cwd?: string;
  onShowEarlier?: () => void;
  onEdit?: (edit: MessageEdit) => Promise<void>;
  editDisabled?: boolean;
  omitLiveReasoning?: boolean;
  observedStart?: { id: string; at: number } | null;
  ownerWindow?: Window;
}) {
  const [editing, setEditing] = useState<(MessageEdit & { itemId: string }) | null>(null),
    [saving, setSaving] = useState(false),
    [editError, setEditError] = useState('');
  const savingRef = useRef(false);
  async function save() {
    if (!editing || !onEdit || editDisabled || savingRef.current || editError) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await onEdit(editing);
      setEditing(null);
    } catch (e) {
      setEditError(
        String(e) +
          ' Check the conversation list before trying again; a fork may already have been created.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const items = turns.flatMap((turn) => {
    const lastReply = turn.items.findLast(
      (item) => item.type === 'agentMessage' && item.phase !== 'commentary',
    );
    const entries = turn.items
      .filter(
        (item) =>
          item.type !== 'reasoning' ||
          (progressSummary(item) &&
            !(omitLiveReasoning && turn.status === 'inProgress' && item === turn.items.at(-1))),
      )
      .map((item) => ({ item: item as any, turn }));
    if (turn.startedAt != null) {
      const firstWork = entries.findIndex((e) => e.item.type !== 'userMessage');
      entries.splice(firstWork < 0 ? entries.length : firstWork, 0, {
        item: { id: turn.id + 'start', type: 'turnStart' },
        turn,
      });
    }
    if (turn.error)
      entries.push({
        item: { id: turn.id + 'error', type: 'error', message: turn.error.message },
        turn,
      });
    if (turn.status !== 'inProgress')
      entries.push({ item: { id: turn.id + 'outcome', type: 'turnOutcome' }, turn });
    return entries.map((entry) => ({ ...entry, final: entry.item.id === lastReply?.id }));
  });
  const groups: { key: string; activity: boolean; entries: typeof items }[] = [];
  for (const entry of items) {
    const { item, turn } = entry;
    const activity = [
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'dynamicToolCall',
      'collabAgentToolCall',
      'webSearch',
      'functionCallOutput',
    ].includes(item.type);
    const previous = groups.at(-1);
    if (activity && previous?.activity && previous.entries[0].turn.id === turn.id)
      previous.entries.push(entry);
    else groups.push({ key: turn.id + item.id, activity, entries: [entry] });
  }
  const renderEntry = ({ item, turn, final }: (typeof items)[number]) => {
    if (item.type === 'turnStart')
      return (
        <div className="turnStart" key={item.id}>
          <Timing timestamp={turn.startedAt} label="Started" />
        </div>
      );
    const latest = turn === turns.at(-1);
    const scopeToTurn = goalActive || !latest;
    if (item.type === 'turnOutcome') {
      const completed = turn.status === 'completed',
        failed = turn.status === 'failed';
      const label = scopeToTurn
        ? completed
          ? 'Turn finished'
          : failed
            ? 'Turn failed'
            : 'Turn interrupted'
        : completed
          ? 'Finished'
          : failed
            ? 'Failed'
            : 'Stopped';
      const detail =
        latest && goalActive
          ? `${agent} is still pursuing the goal.`
          : scopeToTurn
            ? ''
            : completed
              ? `${agent} has finished this turn.`
              : failed
                ? 'This turn ended with an error.'
                : 'This turn was interrupted.';
      return (
        <div className={'turnOutcome ' + turn.status} key={item.id}>
          {completed ? (
            <CheckCircle2 size={15} />
          ) : failed ? (
            <OctagonX size={15} />
          ) : (
            <PauseCircle size={15} />
          )}
          <strong>{label}</strong>
          {detail && <span>{detail}</span>}
          <Timing
            timestamp={turn.completedAt}
            label="Ended"
            durationMs={
              turn.durationMs ??
              (turn.startedAt != null && turn.completedAt != null
                ? (turn.completedAt - turn.startedAt) * 1000
                : null)
            }
          />
        </div>
      );
    }
    const role =
      item.type === 'userMessage'
        ? 'You'
        : item.type === 'agentMessage'
          ? item.phase === 'commentary'
            ? `${agent} · Progress update`
            : turn.status === 'inProgress'
              ? `${agent} · Reply in progress`
              : final
                ? turn.status === 'completed'
                  ? scopeToTurn
                    ? `${agent} · Turn reply`
                    : `${agent} · Final reply`
                  : `${agent} · Partial reply`
                : `${agent} · Update`
          : item.type === 'plan'
            ? 'Plan'
            : 'Activity';
    const timing = turn.itemTimings?.[item.id];
    const timestamp = timing?.startedAtMs ?? timing?.completedAtMs;
    const draft = onEdit ? editableMessage(turn, item) : null;
    const tool = [
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'dynamicToolCall',
      'collabAgentToolCall',
      'webSearch',
      'functionCallOutput',
    ].includes(item.type);
    return (
      <Message
        key={turn.id + item.id}
        user={item.type === 'userMessage'}
        role={!tool && role}
        timing={
          <Timing
            timestamp={timestamp != null ? timestamp / 1000 : null}
            label={timing?.startedAtMs != null ? undefined : 'Ended'}
            durationMs={
              item.durationMs ??
              (timing?.startedAtMs != null && timing?.completedAtMs != null
                ? timing.completedAtMs - timing.startedAtMs
                : null)
            }
          />
        }
      >
        {editing && editing.itemId === item.id && editing.turnId === turn.id ? (
          <form
            className="messageEditor"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              Edit message
              <textarea
                autoFocus
                maxLength={200000}
                value={editing.text}
                disabled={saving}
                onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              />
            </label>
            <p className="muted">
              Opens your edited message as a draft in a new fork, with the conversation history
              before this turn. Later replies stay in the original. File changes are not undone.
            </p>
            {editing.images.length > 0 && (
              <p>{editing.images.length} attached image(s) will be kept.</p>
            )}
            {editError && (
              <p className="error" role="alert">
                {editError}
              </p>
            )}
            <div className="toolbar wrap">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setEditing(null);
                  setEditError('');
                }}
              >
                Cancel
              </button>
              <button
                className="primary"
                disabled={
                  editDisabled ||
                  saving ||
                  !!editError ||
                  (!editing.text.trim() && !editing.images.length)
                }
              >
                {saving ? 'Creating fork…' : 'Continue in fork'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <Content item={item} host={host} cwd={cwd} onInspect={onShowEarlier} />
            {tool && (
              <span className="toolStepTiming">
                <Timing
                  timestamp={timestamp != null ? timestamp / 1000 : null}
                  durationMs={
                    item.durationMs ??
                    (timing?.startedAtMs != null && timing?.completedAtMs != null
                      ? timing.completedAtMs - timing.startedAtMs
                      : null)
                  }
                />
              </span>
            )}
          </>
        )}
        {draft && !(editing?.itemId === item.id && editing?.turnId === turn.id) && (
          <div className="messageActions">
            <button
              className="editMessageButton"
              aria-label="Edit message"
              title="Edit in a new fork"
              disabled={editDisabled || saving}
              onClick={() => {
                onShowEarlier?.();
                setEditing({ ...draft, itemId: item.id });
                setEditError('');
              }}
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </Message>
    );
  };
  const renderGroup = (group: (typeof groups)[number]) =>
    group.activity ? (
      <Activity
        key={group.key}
        onInspect={onShowEarlier}
        label={toolSummary(group.entries.map((e) => e.item))}
      >
        {group.entries.map(renderEntry)}
      </Activity>
    ) : (
      group.entries.map(renderEntry)
    );
  return (
    <ChatTranscript
      items={groups}
      itemKey={(g) => g.key}
      renderItem={renderGroup}
      onShowEarlier={onShowEarlier}
      groupWork={{
        key: (group) => {
          const entry = group.entries[0],
            type = entry.item.type;
          return !['userMessage', 'turnOutcome', 'error', 'imageGeneration', 'imageView'].includes(
            type,
          ) && !(type === 'agentMessage' && entry.item.phase !== 'commentary')
            ? entry.turn.id
            : undefined;
        },
        wrap: (group, children) => {
          const turn = group.entries[0].turn;
          return (
            <TurnWork
              turn={turn}
              observedStartAt={observedStart?.id === turn.id ? observedStart.at : undefined}
              ownerWindow={ownerWindow}
              onInspect={onShowEarlier}
            >
              {children}
            </TurnWork>
          );
        },
      }}
    />
  );
}
