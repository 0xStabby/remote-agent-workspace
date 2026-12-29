import { useAgentUpdates, AgentNotices } from './AgentUpdates';
import { agentName } from '../lib/agent-name';
import { site } from '../../plugins/client';
import { isVideo, uploadVideo, type VideoAttachment } from '../lib/video-upload';
import { ConversationChanges } from './ConversationChanges';
import { ConversationGoal } from './ConversationGoal';
import { ImageMarkup } from './ImageMarkup';
import { useReportTabActivity } from './TabActivity';
import { ForkIcon } from './ForkIcon';
import { CopyChatId } from './CopyChatId';
import { Select } from './Select';
import React, { useEffectEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { ArrowDown, Paperclip, X, SlidersHorizontal, Info, Images } from 'lucide-react';
import { api, keyOf } from '../lib/api';
import type { Session, Turn, Pending } from '../lib/types';
import { ReplyActivity } from './ReplyActivity';
import { forkDrafts } from '../lib/fork-drafts';
import { Transcript, type MessageEdit } from './Transcript';
import {
  pastedFiles,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  readAttachment,
  type Attachment,
} from '../lib/attachments';
import { permissionMode, type PermissionMode } from '../lib/permissions';
import type { WorkspaceEvents } from '../lib/workspace-events';
import { mergeTurns, turnEvent, prependHistory } from '../lib/turns';
import { Approval } from './Approvals';
import { Composer, useTranscriptFollow } from '../ai-chat';
export function Chat({
  ownerWindow = window,
  readingReady = true,
  currentChat = false,
  harness = 'codex',
  allowFullAccess = true,
  session,
  requests,
  events,
  connected,
  onRefresh,
  onFork,
  onPictures,
}: {
  ownerWindow?: Window;
  readingReady?: boolean;
  currentChat?: boolean;
  harness?: string;
  allowFullAccess?: boolean;
  session: Session;
  requests: Pending[];
  events: WorkspaceEvents;
  connected: boolean;
  onRefresh: () => void;
  onFork: (s: Session) => void;
  onPictures?: () => void;
}) {
  const agent = agentName(harness);
  const manual = harness !== 'codex';
  const composerText = useRef<HTMLTextAreaElement>(null);
  const pasteVersion = useRef(0);
  const [pdf, setPdf] = useState<{ name: string; data: string; size: number }>();
  const [videos, setVideos] = useState<VideoAttachment[]>([]),
    [uploadStatus, setUploadStatus] = useState('');
  const [editingImage, setEditingImage] = useState<Attachment | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false),
    [detailsOpen, setDetailsOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [model, setModel] = useState(''),
    [effort, setEffort] = useState(''),
    [loading, setLoading] = useState(true),
    [ready, setReady] = useState(false);
  const [provider, setProvider] = useState('');
  const [sandboxLabel, setSandboxLabel] = useState('Custom permissions');
  function showPermissions(settings: any) {
    setPermissions(permissionMode(settings));
    const sandbox = settings.sandboxPolicy || settings.sandbox;
    const label = (
      {
        workspaceWrite: 'Workspace write',
        readOnly: 'Read only',
        dangerFullAccess: 'Full access',
      } as Record<string, string>
    )[sandbox?.type];
    setSandboxLabel(
      label && typeof settings.approvalPolicy === 'string'
        ? label + ' · approvals ' + settings.approvalPolicy
        : 'Custom permissions',
    );
  }
  const feed = useAgentUpdates(
    session.host,
    !connected || (manual && !ready) ? 'off' : currentChat ? 'active' : 'chat',
    harness,
    session.id,
  );
  const { models } = feed;
  const catalogModel = models.find((m) => m.model === model);
  const info = site.modelInfo?.(session.host, provider, model);
  const catalogEfforts = catalogModel?.supportedReasoningEfforts?.length
    ? catalogModel.supportedReasoningEfforts
    : info?.efforts
      ? info.efforts.map((reasoningEffort) => ({ reasoningEffort }))
      : [];
  const [goalActive, setGoalActive] = useState(false);
  const [observedStart, setObservedStart] = useState<{ id: string; at: number } | null>(null);
  // The daemon timestamp can jump when its VM clock is corrected.
  function observeStart(turnId: string, at = ownerWindow.performance.now()) {
    setObservedStart((previous) =>
      previous?.id === turnId && previous.at <= at ? previous : { id: turnId, at },
    );
  }
  const [pendingAction, setPendingAction] = useState<string | null>(null),
    [lastActivity, setLastActivity] = useState(Date.now),
    [checkedAt, setCheckedAt] = useState(0),
    [activeFlags, setActiveFlags] = useState<string[]>([]);
  const [images, setImages] = useState<Attachment[]>(
      () => forkDrafts.get(keyOf(session))?.images || [],
    ),
    [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const readingPending = useRef(false);
  const [permissions, setPermissions] = useState<PermissionMode | 'custom'>('custom'),
    [savingPermissions, setSavingPermissions] = useState(false);
  const {
    scroll,
    body: transcriptBody,
    away: awayFromBottom,
    pause: pauseFollowing,
    follow: jumpToLatest,
  } = useTranscriptFollow(turns, ownerWindow);
  const id = keyOf(session),
    [text, setText] = useState(
      () => forkDrafts.get(id)?.text || sessionStorage.getItem('draft:' + id) || '',
    );
  const hydrated = useRef(false);
  const generation = useRef<symbol | null>(null);
  const actionPending = useRef(false);
  const buffer = useRef<any[]>([]);
  const revision = useRef(0);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const syncing = useRef(false);
  const [cwd, setCwd] = useState(session.cwd);
  const [readThrough, setReadThrough] = useState(session.updatedAt);
  const viewed = useRef({ visible: false, through: -1 });
  useEffect(() => {
    const isVisible = () =>
      ready &&
      readingReady &&
      !awayFromBottom &&
      ownerWindow.document.visibilityState === 'visible' &&
      ownerWindow.document.hasFocus() &&
      !!scroll.current?.clientHeight &&
      !document.querySelector('.notificationHistory');
    const off = events.subscribe((event) => {
      if (event.type === 'conversation-visibility-query' && event.key === id && isVisible())
        event.respond();
    });
    const check = () => {
      const visible = isVisible();
      const through = Math.max(
        readThrough,
        ...turns.filter((t) => t.status !== 'inProgress').map((t) => t.completedAt || 0),
      );
      if (visible && (!viewed.current.visible || through > viewed.current.through)) {
        events.emit({ type: 'conversation-viewed', session: { ...session, updatedAt: through } });
        viewed.current.through = through;
      }
      viewed.current.visible = visible;
    };
    check();
    const timer = ownerWindow.setInterval(check, 2000);
    return () => {
      off();
      ownerWindow.clearInterval(timer);
    };
  }, [
    ready,
    readingReady,
    awayFromBottom,
    ownerWindow,
    readThrough,
    turns,
    events,
    id,
    scroll,
    session,
  ]);
  async function load() {
    const current = Symbol();
    generation.current = current;
    hydrated.current = false;
    buffer.current = [];
    setReady(false);
    setLoading(true);
    try {
      const r = await api('sessions/open', { host: session.host, threadId: session.id });
      if (current !== generation.current) return;
      let page = r.initialTurnsPage;
      const openedTurns: Turn[] = page?.data || r.thread.turns || [];
      // Resume can reconstruct running messages with item-N IDs. History and live
      // events use permanent IDs; never mix the two identities in the transcript.
      if (openedTurns.some((turn) => turn.items.some((item) => /^item-\d+$/.test(item.id)))) {
        page = await api('sessions/history', { host: session.host, threadId: session.id });
        if (current !== generation.current) return;
        if (
          !Array.isArray(page.data) ||
          page.data.some((turn: Turn) => turn.items.some((item) => /^item-\d+$/.test(item.id)))
        )
          throw Error('Conversation history is not ready. Retry connection.');
      }
      setReadThrough(r.thread.updatedAt);
      // ACP replay assigns new turn IDs after reconnect. Replace the previous
      // transcript before applying buffered events to avoid duplicating replies.
      const history = page ? [...page.data].reverse() : r.thread.turns;
      setTurns((ts) => (manual ? history : mergeTurns(ts, history)));
      setCursor(page ? page.nextCursor : r.turnsBackwardsCursor || null);
      setCwd(r.cwd || r.thread.cwd || session.cwd);
      showPermissions(r);
      setProvider(r.modelProvider || r.thread.modelProvider || '');
      setModel(r.model || '');
      setEffort(r.reasoningEffort || '');
      setCheckedAt(Date.now());
      setLastActivity(Date.now());
      setActiveFlags(r.thread.status?.activeFlags || []);
      hydrated.current = true;
      for (const e of buffer.current) apply(e);
      buffer.current = [];
      setReady(true);
      setError('');
    } catch (e) {
      if (current === generation.current) setError(String(e));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }

  async function reconcile() {
    if (syncing.current || !hydrated.current || !connected) return;
    syncing.current = true;
    const start = revision.current,
      current = generation.current;
    try {
      const r = await api('sessions/history', { host: session.host, threadId: session.id });
      if (current !== generation.current || !Array.isArray(r.data)) return;
      // Skip running snapshots that overlap live events. Even without overlap,
      // mergeTurns preserves text ahead of history; completed snapshots are authoritative.
      const incoming = [...r.data]
        .reverse()
        .filter((t: Turn) => t.status !== 'inProgress' || start === revision.current);
      for (const turn of incoming)
        if (
          turn.status === 'completed' &&
          turnsRef.current.some((t) => t.id === turn.id && t.status === 'inProgress')
        )
          events.emit({ type: 'reply-recovered', host: session.host, threadId: session.id, turn });
      setCheckedAt(Date.now());
      if (
        incoming.some(
          (t: Turn) =>
            t.status === 'inProgress' &&
            JSON.stringify(t.items) !==
              JSON.stringify(turnsRef.current.find((old) => old.id === t.id)?.items),
        )
      )
        setLastActivity(Date.now());
      if (
        incoming.some(
          (t: Turn) => t.id === turnsRef.current.at(-1)?.id && t.status !== 'inProgress',
        )
      )
        setActiveFlags([]);
      setTurns((ts) => mergeTurns(ts, incoming));
    } catch {
      /* Read-only reconciliation retries on the next tick/focus. */
    } finally {
      syncing.current = false;
    }
  }
  function apply(m: any) {
    const p = m.params || {};
    if (p.threadId !== session.id) return;
    if (manual && m.method === 'raw/modelsChanged') {
      if (p.model) setModel(p.model);
      void feed.catalog.models(true);
      return;
    }
    if (
      m.method.startsWith('item/') ||
      m.method === 'turn/started' ||
      m.method === 'turn/completed'
    )
      revision.current++;
    if (m.method === 'turn/started' && typeof p.turn?.id === 'string') observeStart(p.turn.id);
    if (
      m.method.startsWith('item/') ||
      m.method === 'turn/started' ||
      m.method === 'turn/completed'
    )
      setLastActivity(Date.now());
    if (m.method === 'thread/status/changed') setActiveFlags(p.status?.activeFlags || []);
    if (m.method === 'turn/completed') setActiveFlags([]);
    if (m.method === 'thread/settings/updated') {
      const settings = p.threadSettings;
      showPermissions(settings);
      if ('model' in settings) setModel(settings.model || '');
      if ('modelProvider' in settings) setProvider(settings.modelProvider || '');
      if ('effort' in settings) setEffort(settings.effort || '');
      if (p.threadSettings.cwd) setCwd(p.threadSettings.cwd);
    } else setTurns((ts) => turnEvent(ts, m));
    if (
      m.method === 'turn/completed' ||
      (m.method === 'thread/status/changed' &&
        (p.status?.type !== 'active' || !(turnsRef.current.at(-1)?.status === 'inProgress')))
    )
      void reconcile();
  }
  const receive = useRef<(event: any) => void>(() => {});
  receive.current = (event) => {
    if (event?.type === 'resync' && (!event.host || event.host === session.host)) {
      void load();
      return;
    }
    if (event?.type === 'event' && event.host === session.host) {
      if (!hydrated.current) buffer.current.push(event.message);
      else apply(event.message);
    }
  };
  useLayoutEffect(() => events.subscribe((e) => receive.current(e)), [events]);
  const openSession = useEffectEvent(load);
  const refreshHistory = useEffectEvent(reconcile);
  useEffect(() => {
    void openSession();
    return () => {
      generation.current = null;
    };
  }, [id, session.host, manual]);

  useEffect(() => {
    forkDrafts.delete(id);
  }, [id]);
  useEffect(() => {
    sessionStorage.setItem('draft:' + id, text);
  }, [text, id]);
  useEffect(() => {
    const doc = ownerWindow.document;
    const refresh = () => {
      if (doc.visibilityState === 'visible') void refreshHistory();
    };
    let ticks = 0;
    const timer = ownerWindow.setInterval(() => {
      ticks++;
      if (
        goalActive ||
        turnsRef.current.at(-1)?.status === 'inProgress' ||
        (ticks % 3 === 0 && scroll.current?.clientHeight)
      )
        refresh();
    }, 5000);
    ownerWindow.addEventListener('focus', refresh);
    doc.addEventListener('visibilitychange', refresh);
    return () => {
      ownerWindow.clearInterval(timer);
      ownerWindow.removeEventListener('focus', refresh);
      doc.removeEventListener('visibilitychange', refresh);
    };
  }, [connected, id, ownerWindow, goalActive, scroll]);
  const readOnly = session.canAcceptDirectInput === false;
  const latest = turns.at(-1),
    active = latest?.status === 'inProgress' ? latest : undefined;
  const conversationRequests = requests.filter(
    (r) => r.host === session.host && r.params.threadId === session.id,
  );
  useReportTabActivity(
    session,
    !ready
      ? null
      : conversationRequests.length || activeFlags.some((f) => f.includes('waiting'))
        ? 'Needs attention'
        : goalActive ||
            active ||
            pendingAction === 'send' ||
            pendingAction === 'steer' ||
            pendingAction === 'interrupt'
          ? 'Running'
          : 'Idle',
  );
  const pendingReply =
    pendingAction && ['send', 'steer', 'interrupt'].includes(pendingAction) ? pendingAction : null;
  async function action(action: string, extra: Record<string, unknown> = {}) {
    if (actionPending.current) return;
    if (
      (action === 'send' || action === 'steer') &&
      (!hydrated.current ||
        !connected ||
        readOnly ||
        readingPending.current ||
        editingImage ||
        (!text.trim() && !images.length && !videos.length && !pdf))
    )
      return;
    actionPending.current = true;
    setPendingAction(action);
    if (action === 'send' || action === 'steer') {
      setLastActivity(Date.now());
      jumpToLatest();
    }
    const sentAt = ownerWindow.performance.now();
    setBusy(true);
    setError('');
    try {
      const r = await api('sessions/action', {
        host: session.host,
        threadId: session.id,
        action,
        ...extra,
      });
      if (action === 'send' || action === 'steer') {
        setText('');
        setImages([]);
        setPdf(undefined);
        setVideos([]);
        if (r.turn) {
          observeStart(r.turn.id, sentAt);
          setTurns((ts) => mergeTurns(ts, [r.turn]));
        }
      }
      if (action === 'fork' && r.thread) onFork({ ...r.thread, host: session.host });
      onRefresh();
    } catch (e) {
      setError(String(e));
      if (['send', 'steer', 'interrupt'].includes(action)) await reconcile();
    } finally {
      actionPending.current = false;
      setPendingAction(null);
      setBusy(false);
    }
  }
  async function editMessage(edit: MessageEdit) {
    if (actionPending.current || !ready || !connected || readOnly)
      throw new Error('Conversation is not ready.');
    actionPending.current = true;
    setBusy(true);
    try {
      const r = await api('sessions/action', {
        host: session.host,
        threadId: session.id,
        action: 'fork',
        beforeTurnId: edit.turnId,
      });
      if (!r.thread?.id) throw new Error('Fork response unavailable.');
      const fork = { ...r.thread, host: session.host };
      forkDrafts.set(keyOf(fork), { text: edit.text, images: edit.images });
      onFork(fork);
      onRefresh();
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  async function changePermissions(mode: PermissionMode) {
    if (actionPending.current || active || !ready || !connected || readOnly) return;
    actionPending.current = true;
    setSavingPermissions(true);
    setError('');
    try {
      await api('sessions/permissions', {
        host: session.host,
        threadId: session.id,
        permissionMode: mode,
      });
      setPermissions(mode);
    } catch (e) {
      setError(String(e));
      setReady(false);
      hydrated.current = false;
    } finally {
      actionPending.current = false;
      setSavingPermissions(false);
    }
  }
  function handlePaste(event: Event, data: DataTransfer | null) {
    const version = ++pasteVersion.current;
    const files = pastedFiles(data);
    if (files.length) {
      event.preventDefault();
      void attach(files);
      return;
    }
    if (data?.getData('text/plain') || data?.getData('text/uri-list')) return;
    // Leave native insertion enabled in case beforeinput supplies the missing file.
    if (event.type === 'paste' && event.isTrusted) void recoverPaste(version);
  }
  useEffect(() => {
    const field = composerText.current;
    function beforeInput(event: InputEvent) {
      if (
        event.inputType === 'insertFromPaste' &&
        event.dataTransfer &&
        pastedFiles(event.dataTransfer).length
      )
        handlePaste(event, event.dataTransfer);
    }
    field?.addEventListener('beforeinput', beforeInput);
    return () => field?.removeEventListener('beforeinput', beforeInput);
  });
  async function recoverPaste(version: number) {
    try {
      const items = await ownerWindow.navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t === 'application/pdf' || t === 'web application/pdf');
        if (!type) continue;
        const blob = await item.getType(type);
        if (version !== pasteVersion.current || !composerText.current) return;
        await attach([new File([blob], 'Pasted.pdf', { type: 'application/pdf' })]);
        return;
      }
    } catch {
      /* Clipboard access can be unavailable or declined. */
    }
    if (version === pasteVersion.current && composerText.current)
      setError('The browser didn’t provide a file to paste. Try the paperclip.');
  }
  async function attach(files: File[]) {
    if (readOnly || actionPending.current || readingPending.current) return;
    readingPending.current = true;
    setReading(true);
    setError('');
    try {
      const documents: File[] = [];
      for (const file of files) {
        if (
          file.type === 'application/pdf' ||
          /\.pdf$/i.test(file.name) ||
          ((!file.type || file.type === 'application/octet-stream') &&
            (await file.slice(0, 5).text()) === '%PDF-')
        )
          documents.push(file);
      }
      if (documents.length + Number(!!pdf) > 1) throw new Error('Attach one PDF per message.');
      const media = files.filter((f) => !documents.includes(f));
      const clips = media.filter(isVideo),
        photos = media.filter((f) => !isVideo(f));
      if (videos.length + clips.length > 1) throw new Error('Attach one video per message.');
      if (
        (pdf?.size || documents[0]?.size || 0) +
          images.reduce((n, image) => n + image.size, 0) +
          photos.reduce((n, file) => n + file.size, 0) >
        MAX_IMAGE_BYTES
      )
        throw new Error('Images and PDF must total 20 MB or less.');
      const added = await Promise.all(photos.map(readAttachment));
      const document = documents[0];
      let pendingPdf;
      if (document) {
        setUploadStatus('Reading PDF…');
        if (
          (await document.slice(0, 5).text()) !== '%PDF-' ||
          !(await document.slice(-4096).text()).includes('%%EOF')
        )
          throw new Error('Invalid or incomplete PDF.');
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(new Error('Could not read PDF.'));
          reader.readAsDataURL(document);
        });
        pendingPdf = { name: document.name, data, size: document.size };
      }
      for (const clip of clips) {
        const video = await uploadVideo(clip, session.host, session.id, setUploadStatus);
        setVideos((current) => [...current, video]);
      }
      if (pendingPdf) setPdf(pendingPdf);
      setImages((current) => [...current, ...added]);
    } catch (e) {
      setError(String(e));
    } finally {
      readingPending.current = false;
      setReading(false);
      setUploadStatus('');
    }
  }
  return (
    <section className="chat">
      <header className={'chatHeader' + (detailsOpen ? ' showDetails' : '')}>
        <div>
          <span className="eyebrow">{session.host}</span>
          <h2>
            <ForkIcon session={session} />
            {session.name || session.preview?.slice(0, 70) || 'Untitled session'}
          </h2>
          <div className="conversationDirectory">
            <span>Working directory</span>
            <code aria-label="Working directory" title={cwd}>
              {cwd}
            </code>
          </div>
        </div>
        <button
          type="button"
          className="mobileDetailsToggle"
          title="Conversation details"
          aria-label="Conversation details"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
        >
          <Info size={17} />
        </button>
        {onPictures && (
          <button
            className="chatPictures"
            title="Pictures"
            aria-label="Pictures"
            onClick={onPictures}
          >
            <Images size={17} />
          </button>
        )}
        <details className="sessionMenu">
          <summary aria-label="Session actions">•••</summary>
          <CopyChatId id={session.id} />
          {!manual && (
            <>
              <button
                onClick={() => {
                  const name = ownerWindow.prompt('Session name', session.name || '');
                  if (name) void action('rename', { text: name });
                }}
              >
                Rename
              </button>
              <button onClick={() => void action('fork')}>Fork</button>
              <button
                onClick={() => {
                  if (ownerWindow.confirm('Archive this session?')) void action('archive');
                }}
              >
                Archive
              </button>
            </>
          )}
          <button onClick={() => void load()}>Refresh</button>
        </details>
      </header>
      <div className="transcript" ref={scroll} tabIndex={0} aria-label="Conversation messages">
        <div className="transcriptBody" ref={transcriptBody}>
          {cursor && (
            <button
              disabled={loading}
              onClick={() => {
                pauseFollowing();
                setLoading(true);
                void api('sessions/history', { host: session.host, threadId: session.id, cursor })
                  .then((r) => {
                    setTurns((ts) => prependHistory(ts, [...r.data].reverse()));
                    setCursor(r.nextCursor);
                  })
                  .catch((e) => setError(String(e)))
                  .finally(() => setLoading(false));
              }}
            >
              Load older messages
            </button>
          )}
          {loading && <p className="muted">Loading conversation…</p>}
          {!loading && !turns.length && (
            <div className="empty">
              <h3>A fresh thread.</h3>
              <p>Give {agent} a task in this project.</p>
            </div>
          )}
          <Transcript
            agent={agent}
            goalActive={goalActive}
            turns={turns}
            observedStart={observedStart}
            ownerWindow={ownerWindow}
            host={session.host}
            cwd={cwd}
            onShowEarlier={pauseFollowing}
            onEdit={manual ? undefined : editMessage}
            omitLiveReasoning
            editDisabled={busy || !ready || !connected || readOnly}
          />
          {requests
            .filter((r) => r.host === session.host && r.params.threadId === session.id)
            .map((r) => (
              <Approval key={String(r.id)} request={r} onChange={onRefresh} />
            ))}
          {(active || pendingReply || loading || !connected || conversationRequests.length > 0) && (
            <ReplyActivity
              agent={agent}
              key={active?.id || pendingReply || 'loading'}
              turn={active}
              observedStartAt={observedStart?.id === active?.id ? observedStart?.at : undefined}
              pending={pendingReply}
              loading={loading}
              connected={connected}
              requests={conversationRequests}
              flags={activeFlags}
              lastActivity={lastActivity}
              checkedAt={checkedAt}
              ownerWindow={ownerWindow}
            />
          )}
        </div>
      </div>
      {awayFromBottom && (
        <div className="jumpToLatest">
          <button type="button" onClick={jumpToLatest}>
            <ArrowDown size={14} />
            Jump to latest
          </button>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
          {!ready && (
            <button disabled={loading} onClick={() => void load()}>
              Retry connection
            </button>
          )}
        </div>
      )}
      <div className="conversationPills">
        <ConversationChanges turn={turns.at(-1)} />
        {!manual && (
          <ConversationGoal
            onActiveChange={setGoalActive}
            key={id}
            session={session}
            events={events}
            connected={connected}
            ready={ready}
            ownerWindow={ownerWindow}
          />
        )}
      </div>
      <Composer
        ownerWindow={ownerWindow}
        onSend={() => {
          if (manual && active) return;
          void action(active ? 'steer' : 'send', {
            text,
            pdf,
            images: images.map(({ url }) => ({ url })),
            ...(videos.length ? { videos: videos.map((v) => v.id) } : {}),
            turnId: active?.id,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          });
        }}
        before={
          currentChat &&
          connected &&
          ready &&
          !active &&
          !busy && (
            <AgentNotices
              feed={feed}
              host={session.host}
              model={model}
              choose={(m) => {
                setModel(m.model);
                setEffort(m.defaultReasoningEffort || '');
              }}
            />
          )
        }
        ref={composerText}
        enterKeyHint="enter"
        onFocus={() => setControlsOpen(false)}
        aria-label={'Message ' + agent}
        disabled={readOnly || busy}
        onPaste={(e) => handlePaste(e.nativeEvent, e.clipboardData)}
        placeholder={
          active
            ? manual
              ? 'Wait for the current reply…'
              : 'Steer this session…'
            : 'What would you like to work on?'
        }
        value={text}
        onText={(next) => {
          pasteVersion.current++;
          setText(next);
        }}
        aria-describedby={'composer-shortcuts-' + id}
      >
        <input
          ref={picker}
          type="file"
          aria-label="Choose images or video, or a PDF"
          hidden
          multiple
          accept={[
            ...IMAGE_TYPES,
            'application/pdf',
            '.pdf',
            'video/*',
            '.mov',
            '.mp4',
            '.m4v',
            '.webm',
          ].join(',')}
          disabled={readOnly || busy || reading}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files || []);
            e.currentTarget.value = '';
            void attach(files);
          }}
        />
        {images.length > 0 && (
          <div className="attachmentPreviews" aria-label="Image attachments">
            {images.map((image) => (
              <div className="attachmentPreview" key={image.id}>
                <button
                  type="button"
                  className="attachmentEdit"
                  aria-label={'Mark up ' + image.name}
                  title="Click to mark up image"
                  disabled={readOnly || busy || reading}
                  onClick={() => setEditingImage(image)}
                >
                  <img src={image.url} alt={image.name} />
                  <span>Mark up</span>
                </button>
                <span title={image.name}>{image.name}</span>
                <button
                  type="button"
                  aria-label={'Remove ' + image.name}
                  disabled={busy || reading}
                  onClick={() => setImages((current) => current.filter((i) => i.id !== image.id))}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {pdf && (
          <div className="videoAttachment">
            <div>
              <strong style={{ overflowWrap: 'anywhere' }}>{pdf.name}</strong>
              <span>PDF · {Math.ceil(pdf.size / 1024)} KB</span>
            </div>
            <button
              type="button"
              aria-label={'Remove ' + pdf.name}
              disabled={busy || reading}
              onClick={() => setPdf(undefined)}
            >
              <X size={14} />
            </button>
          </div>
        )}
        {videos.map((video) => (
          <div className="videoAttachment" key={video.id}>
            <img src={'/api/videos/' + video.id + '/preview'} alt="Video frame samples" />
            <div>
              <strong>{video.name}</strong>
              <span>{Math.round(video.duration)} seconds · 12 visual samples</span>
              <small>
                {video.hasAudio
                  ? 'Audio is retained in the original; it is not automatically transcribed.'
                  : 'No audio detected.'}{' '}
                The original is available for closer review.
              </small>
            </div>
            <button
              type="button"
              aria-label={'Remove ' + video.name}
              disabled={busy || reading}
              onClick={() => setVideos([])}
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <div className="composerFooter">
          <button
            type="button"
            title="Attach images, a PDF (20 MB combined), or one video (up to 512 MB, 10 minutes)"
            aria-label="Attach images or video, or a PDF"
            disabled={readOnly || busy || reading}
            onClick={() => picker.current?.click()}
          >
            <Paperclip size={16} />
          </button>
          {reading && <span role="status">{uploadStatus || 'Reading images…'}</span>}
          <button
            type="button"
            className="composerControlsToggle"
            title="Conversation controls"
            aria-label="Conversation controls"
            aria-expanded={controlsOpen}
            aria-controls={'controls-' + id}
            onClick={() => setControlsOpen((v) => !v)}
          >
            <SlidersHorizontal size={16} />
            <span>Controls</span>
          </button>
          <div
            id={'controls-' + id}
            className={'composerSettingsPanel' + (controlsOpen ? ' isOpen' : '')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setControlsOpen(false);
                e.stopPropagation();
                e.currentTarget.parentElement
                  ?.querySelector<HTMLButtonElement>('.composerControlsToggle')
                  ?.focus();
              }
            }}
          >
            <div className="composerSettingsHeading">
              Conversation controls
              <button
                type="button"
                aria-label="Close conversation controls"
                onClick={() => setControlsOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            {provider && (
              <span className="conversationProvider">
                Provider <strong>{provider}</strong>
                {info?.providerLabel && ' · ' + info.providerLabel}
              </span>
            )}
            {manual ? (
              <>
                <span className="conversationRuntime">
                  {!models.length && 'Agent default model · '}Manual approvals · No RAW filesystem
                  sandbox
                </span>
                {models.length > 0 && (
                  <Select
                    aria-label="Model"
                    disabled={!!active || busy || !ready}
                    value={model || models.find((m) => m.isDefault)?.model || ''}
                    onChange={(e) => setModel(e.target.value)}
                  >
                    {models.map((m) => (
                      <option key={m.id} value={m.model}>
                        {m.displayName || m.model}
                      </option>
                    ))}
                  </Select>
                )}
                <button
                  type="button"
                  disabled={feed.refreshing}
                  onClick={() => void feed.catalog.models(true)}
                >
                  Refresh models
                </button>
                {feed.modelError && <small>{feed.modelError}</small>}
              </>
            ) : (
              <>
                <span className="composerSettingLabel">Model</span>
                <button
                  type="button"
                  disabled={feed.refreshing}
                  onClick={() => void feed.catalog.models(true)}
                >
                  {feed.refreshing ? 'Refreshing…' : 'Refresh models'}
                </button>
                {feed.modelError && <small>{feed.modelError}</small>}
                <Select
                  aria-label="Model"
                  value={model}
                  onChange={(e) => {
                    const selected = e.target.value;
                    setModel(selected);
                    if (selected)
                      void api('preferences/model', { model: selected }).catch((err) =>
                        setError(String(err)),
                      );
                  }}
                >
                  <option value="">Current model</option>
                  {model && !catalogModel && <option value={model}>{model}</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.model}>
                      {m.displayName || m.model}
                    </option>
                  ))}
                </Select>
                <span className="composerSettingLabel">Thinking effort</span>
                <Select
                  aria-label="Reasoning effort"
                  value={effort}
                  onChange={(e) => setEffort(e.target.value)}
                >
                  <option value="">Default effort</option>
                  {effort && !catalogEfforts.some((r: any) => r.reasoningEffort === effort) && (
                    <option value={effort}>{effort}</option>
                  )}
                  {catalogEfforts.map((r: any) => (
                    <option key={r.reasoningEffort} value={r.reasoningEffort}>
                      {r.reasoningEffort}
                    </option>
                  ))}
                </Select>
                <span className="composerSettingLabel">Permissions</span>
                <Select
                  aria-label="Conversation permissions"
                  value={permissions}
                  disabled={
                    readOnly || busy || savingPermissions || !ready || !connected || !!active
                  }
                  title={
                    active
                      ? 'Stop or finish this task to change permissions'
                      : 'Applies to subsequent tasks in this conversation'
                  }
                  onChange={(e) => {
                    setControlsOpen(false);
                    void changePermissions(e.target.value as PermissionMode);
                  }}
                >
                  {permissions === 'custom' && <option value="custom">{sandboxLabel}</option>}
                  {allowFullAccess && <option value="full">Full permissions</option>}
                  <option value="workspace">Workspace access</option>
                  <option value="read-only">Read only</option>
                </Select>
              </>
            )}
            {info?.description && <span className="conversationRuntime">{info.description}</span>}
          </div>
          <span className="spacer" />
          {active && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void action('interrupt', { turnId: active.id })}
            >
              Stop
            </button>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              savingPermissions ||
              !!(active && manual) ||
              reading ||
              readOnly ||
              !ready ||
              !connected ||
              (!text.trim() && !images.length && !videos.length && !pdf)
            }
          >
            {busy
              ? 'Sending…'
              : !ready || !connected
                ? 'Connecting…'
                : active
                  ? manual
                    ? 'Working…'
                    : 'Steer ↗'
                  : 'Send ↗'}
          </button>
        </div>
        <small id={'composer-shortcuts-' + id}>
          Enter to send · Shift+Enter or Ctrl+J for a new line
          {savingPermissions
            ? ' · Saving permissions…'
            : active
              ? ' · Permissions can be changed after this task finishes.'
              : ''}
        </small>
      </Composer>
      {editingImage && (
        <ImageMarkup
          key={editingImage.id}
          image={editingImage}
          maxBytes={
            MAX_IMAGE_BYTES -
            images.filter((i) => i.id !== editingImage.id).reduce((n, i) => n + i.size, 0)
          }
          onClose={() => setEditingImage(null)}
          onSave={(edited) => {
            setImages((current) => current.map((i) => (i.id === edited.id ? edited : i)));
            setEditingImage(null);
          }}
        />
      )}
    </section>
  );
}
