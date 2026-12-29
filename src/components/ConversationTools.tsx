import { tabTitle } from '../lib/conversation-layout';
import { TabActivity } from './TabActivity';
import { ForkIcon } from './ForkIcon';
import { Select } from './Select';
import React, {
  useEffectEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Actions, DockLocation, Layout, type Action } from 'flexlayout-react';
import { Plus, X, ArrowUpRight } from 'lucide-react';
import type { Session, ToolWidget } from '../lib/types';
import type { ConversationToolsState } from '../hooks/useWorkspaces';
import { startGroupDrag, endGroupDrag, groupDrag, dropPosition } from '../lib/group-drag';
import type { GroupDrop } from '../lib/conversation-groups';
import { keyOf } from '../lib/api';
import {
  createConversationModel,
  saveConversationModel,
  syncConversations,
  tabs,
  focusConversation,
} from '../lib/conversation-layout';
const NO_COMPANIONS: Session[] = [];
const EMPTY: ConversationToolsState = { widgets: [], geometry: null };
export function ConversationTools({
  layoutId,
  companions = NO_COMPANIONS,
  active,
  onSelect,
  onGroup,
  onDetach,
  session,
  state = EMPTY,
  narrow,
  renderChat,
  renderWidget,
  onChange,
  onAdd,
}: {
  layoutId?: string;
  companions?: Session[];
  active?: string;
  onSelect?: (s: Session) => void;
  onGroup?: (source: string, whole: boolean, drop: GroupDrop) => void;
  onDetach?: (key: string) => void;
  session: Session;
  state?: ConversationToolsState;
  narrow: boolean;
  renderChat: (s: Session) => React.ReactNode;
  renderWidget: (w: ToolWidget) => React.ReactNode;
  onChange: (value: Partial<ConversationToolsState>) => void;
  onAdd: () => void;
}) {
  const sessions = useMemo(() => [session, ...companions], [session, companions]),
    id = keyOf(session);
  const root = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<GroupDrop | null>(null),
    previousActive = useRef(active);
  useEffect(() => {
    const clear = () => setHover(null);
    window.addEventListener('workspace-group-drag-end', clear);
    return () => window.removeEventListener('workspace-group-drag-end', clear);
  }, []);
  const [model, setModel] = useState(() =>
      createConversationModel(state.geometry, sessions, state.widgets),
    ),
    [, redraw] = useState(0);
  useEffect(() => {
    const focus = (event: Event) => {
      const detail = (event as CustomEvent<string | { key: string; layout: string }>).detail;
      if (typeof detail !== 'string' && detail.layout !== layoutId) return;
      const key = typeof detail === 'string' ? detail : detail.key;
      if (!sessions.some((s) => keyOf(s) === key)) return;
      focusConversation(model, key, narrow);
      root.current?.ownerDocument.defaultView?.focus();
    };
    window.addEventListener('workspace-focus-conversation', focus);
    return () => window.removeEventListener('workspace-focus-conversation', focus);
  }, [model, sessions, narrow, layoutId]);
  const last = useRef(state.geometry),
    syncing = useRef(false),
    previousNarrow = useRef(narrow),
    known = useRef(new Set(state.widgets.map((w) => w.id)));
  useLayoutEffect(() => {
    if (state.geometry !== last.current) {
      last.current = state.geometry;
      known.current = new Set(state.widgets.map((w) => w.id));
      setModel(createConversationModel(state.geometry, sessions, state.widgets));
    }
  }, [state.geometry, sessions, state.widgets]);
  function save() {
    const geometry = saveConversationModel(model);
    last.current = geometry;
    onChange({ geometry });
  }
  const saveAddedTools = useEffectEvent(save);
  useLayoutEffect(() => {
    syncing.current = true;
    try {
      const additions = state.widgets.filter((w) => !known.current.has(w.id));
      syncConversations(model, sessions, state.widgets);
      // The first tool opens beside the chat, rather than hiding it behind a tab.
      if (additions.length && known.current.size === 0) {
        const chat = model.getNodeById(id);
        if (chat?.getParent())
          model.doAction(
            Actions.moveNode(
              additions[0].id,
              chat.getParent()!.getId(),
              DockLocation.RIGHT,
              -1,
              true,
            ),
          );
      }
      known.current = new Set(state.widgets.map((w) => w.id));
      model.doAction(
        Actions.updateModelAttributes({
          tabEnablePopout: false,
          tabEnableDrag: !narrow,
          tabSetEnableDrag: !narrow,
          tabSetEnableDivide: !narrow,
          tabSetEnableMaximize: !narrow,
          enableEdgeDock: !narrow,
          tabSetEnableTabStrip: state.widgets.length > 0 || sessions.length > 1,
          tabSetMinWidth: narrow ? 0 : 240,
          tabSetMinHeight: narrow ? 0 : 180,
        }),
      );
      if (previousNarrow.current && !narrow) {
        const max = model.getMaximizedTabset();
        if (max) model.doAction(Actions.maximizeToggle(max.getId()));
      }
      previousNarrow.current = narrow;
      if (active !== previousActive.current) {
        previousActive.current = active;
        if (active && sessions.some((s) => keyOf(s) === active))
          focusConversation(model, active, narrow);
      }
      if (!model.getActiveTabset()?.getSelectedNode()) focusConversation(model, id, narrow);
      if (narrow)
        focusConversation(model, model.getActiveTabset()?.getSelectedNode()?.getId() || id, true);
      if (additions.length) saveAddedTools();
    } finally {
      syncing.current = false;
    }
    redraw((v) => v + 1);
  }, [model, sessions, state.widgets, narrow, active, id]);
  function changed(_model: unknown, action: Action) {
    if (syncing.current) return;
    if (action.type === Actions.DELETE_TAB) {
      const remaining = new Set(tabs(model).map((t) => t.getId()));
      onChange({
        widgets: state.widgets.filter((w) => remaining.has(w.id)),
        geometry: saveConversationModel(model),
      });
      last.current = saveConversationModel(model);
    } else {
      if (narrow) {
        syncing.current = true;
        try {
          focusConversation(model, model.getActiveTabset()?.getSelectedNode()?.getId() || id, true);
        } finally {
          syncing.current = false;
        }
      }
      save();
    }
    const selected = model.getActiveTabset()?.getSelectedNode()?.getId();
    const selectedSession = sessions.find((s) => keyOf(s) === selected);
    if (selectedSession && selected !== active) onSelect?.(selectedSession);
    redraw((v) => v + 1);
  }
  const selected = model.getActiveTabset()?.getSelectedNode()?.getId() || id;
  function dragOver(e: React.DragEvent<HTMLDivElement>) {
    const drag = layoutId && groupDrag(e, layoutId);
    if (!drag) return;
    e.stopPropagation();
    e.preventDefault();
    if (!e.shiftKey || sessions.some((s) => keyOf(s) === drag.key)) {
      setHover(null);
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.dataTransfer.dropEffect = 'move';
    setHover(dropPosition(e, e.currentTarget));
  }
  // Chat/tool portals retain their React instances while moving. Native listeners
  // follow the physical panel so drops over their content reach this group too.
  useEffect(() => {
    const el = root.current!;
    const over = (event: DragEvent) =>
      dragOver(event as unknown as React.DragEvent<HTMLDivElement>);
    const leave = (event: DragEvent) => {
      if (!el.contains(event.relatedTarget as Node)) setHover(null);
    };
    const drop = (event: DragEvent) => {
      const e = event as unknown as React.DragEvent<HTMLDivElement>,
        drag = layoutId && groupDrag(e, layoutId);
      if (!drag) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.shiftKey && !sessions.some((s) => keyOf(s) === drag.key))
        onGroup?.(drag.key, drag.whole, dropPosition(e, el));
      endGroupDrag();
      setHover(null);
    };
    el.addEventListener('dragenter', over, true);
    el.addEventListener('dragover', over, true);
    el.addEventListener('dragleave', leave);
    el.addEventListener('drop', drop, true);
    return () => {
      el.removeEventListener('dragenter', over, true);
      el.removeEventListener('dragover', over, true);
      el.removeEventListener('dragleave', leave);
      el.removeEventListener('drop', drop, true);
    };
  });
  return (
    <div
      ref={root}
      className="conversationTools"
      data-conversation-tools={id}
      onDragStartCapture={(e) => {
        if (!layoutId) return;
        const tab = (e.target as HTMLElement).closest('.flexlayout__tab_button');
        const link = tab?.querySelector<HTMLElement>('[data-inner-conversation]');
        if (link)
          startGroupDrag(e, {
            layout: layoutId,
            key: link.dataset.innerConversation!,
            whole: false,
          });
      }}
      onDragEndCapture={() => {
        endGroupDrag();
        setHover(null);
      }}
    >
      {hover && (
        <div className={'groupDropHint ' + hover.location}>
          Add to this group · {hover.location === 'center' ? 'as a tab' : hover.location}
        </div>
      )}
      {narrow && (state.widgets.length > 0 || sessions.length > 1) && (
        <Select
          className="conversationPicker"
          aria-label="Conversation panel"
          value={selected}
          onChange={(e) => model.doAction(Actions.selectTab(e.target.value))}
        >
          {sessions.map((s) => (
            <option key={keyOf(s)} value={keyOf(s)}>
              {sessions.length === 1 ? 'Chat' : tabTitle(s)}
            </option>
          ))}
          {state.widgets.map((w) => (
            <option key={w.id} value={w.id}>
              {w.kind}
            </option>
          ))}
        </Select>
      )}
      <div className="conversationToolsLayout">
        <Layout
          model={model}
          realtimeResize
          onModelChange={changed}
          onAction={(a) =>
            a.type === Actions.DELETE_TAB && sessions.some((s) => keyOf(s) === a.data.node)
              ? undefined
              : a
          }
          factory={(node) => {
            const chat = sessions.find((s) => keyOf(s) === node.getId());
            return (
              <div
                className={chat ? 'conversationToolChat' : 'toolWidget'}
                data-inner-panel={node.getId()}
                onFocusCapture={() => {
                  if (chat && keyOf(chat) !== active) onSelect?.(chat);
                }}
              >
                {chat
                  ? renderChat(chat)
                  : state.widgets.find((w) => w.id === node.getId()) &&
                    renderWidget(state.widgets.find((w) => w.id === node.getId())!)}
              </div>
            );
          }}
          onRenderTab={(node, values) => {
            const chat = sessions.find((s) => keyOf(s) === node.getId());
            values.content = (
              <span
                className="toolTabName"
                data-inner-conversation={chat ? keyOf(chat) : undefined}
              >
                {chat && (
                  <>
                    <TabActivity sessions={[chat]} />
                    <ForkIcon session={chat} />
                  </>
                )}
                {chat ? (sessions.length > 1 ? tabTitle(chat) : 'Chat') : node.getName()}
              </span>
            );
            if (chat && sessions.length > 1)
              values.buttons.push(
                <button
                  key="detach"
                  className="conversationClose"
                  aria-label={'Move ' + (chat.name || 'conversation') + ' to its own tab'}
                  title="Move to its own tab"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDetach?.(keyOf(chat));
                  }}
                >
                  <ArrowUpRight size={13} />
                </button>,
              );
            if (!chat)
              values.buttons.push(
                <button
                  key="close"
                  className="conversationClose"
                  aria-label={'Close ' + node.getName() + ' widget'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    model.doAction(Actions.deleteTab(node.getId()));
                  }}
                >
                  <X size={13} />
                </button>,
              );
          }}

          onRenderTabSet={(_node, values) => {
            if (state.widgets.length || sessions.length > 1)
              values.stickyButtons.push(
                <button
                  key="add"
                  className="conversationClose"
                  aria-label="Add conversation tool"
                  onClick={onAdd}
                >
                  <Plus size={14} />
                </button>,
              );
          }}
        />
      </div>
    </div>
  );
}
