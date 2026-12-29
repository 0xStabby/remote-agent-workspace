import { TabActivity } from './TabActivity';
import { ForkIcon } from './ForkIcon';
import React, { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Actions, DockLocation, Model, Layout, type Action } from 'flexlayout-react';
import { X, CopyX, ExternalLink, PanelLeftClose, Wrench, MoreHorizontal } from 'lucide-react';
import { startGroupDrag, endGroupDrag } from '../lib/group-drag';
import { keyOf } from '../lib/api';
import { ordinaryClick, sessionPath } from '../hooks/useRoute';
import type { Session, ToolWidget } from '../lib/types';
import {
  createConversationModel,
  focusConversation,
  LAYOUT_KEY,
  saveConversationModel,
  syncConversations,
  tabTitle,
  tabs,
  selectConversationTab,
} from '../lib/conversation-layout';
import 'flexlayout-react/style/dark.css';
import './conversation-workspace.css';

const EMPTY_WIDGETS: ToolWidget[] = [];
type Props = {
  renderActivity?: (session: Session) => React.ReactNode;
  layoutId?: string;
  onGroupMenu?: (session: Session, anchor: HTMLElement) => void;
  widgets?: ToolWidget[];
  renderWidget?: (widget: ToolWidget) => React.ReactNode;
  onWidgets?: (widgets: ToolWidget[]) => void;
  onAddWidget?: () => void;
  onConversationTool?: (session: Session) => void;
  visible: boolean;
  savedGeometry: string | null;
  onGeometry: (value: string) => void;
  sessions: Session[];
  active: string;
  narrow: boolean;
  renderChat: (session: Session, ownerWindow: Window) => React.ReactNode;
  onSelect: (session: Session) => void;
  onClose: (ids: string[], next: string | undefined) => void;
};
// FlexLayout moves an existing portal after the popup document and its styles
// load. The window returned at render time can still hold the initial blank
// document. Follow the actual node so observers bind to the document in use.
function ConversationPane({
  session,
  renderChat,
  focus,
}: {
  session: Session;
  renderChat: Props['renderChat'];
  focus: () => void;
}) {
  const [owner, setOwner] = useState<Window>(window);
  const bind = useCallback((pane: HTMLDivElement | null) => {
    if (!pane) return;
    const portal = pane.closest('.flexlayout__tab_moveable');
    const observer = new MutationObserver(sync);
    function sync() {
      const next = pane!.ownerDocument.defaultView;
      if (next) setOwner(next);
      if (portal?.parentNode) {
        observer.disconnect();
        observer.observe(portal.parentNode, { childList: true });
      }
    }
    sync();
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={bind}
      className="conversationPane"
      data-conversation={keyOf(session)}
      onFocusCapture={focus}
    >
      {renderChat(session, owner)}
    </div>
  );
}

export function ConversationWorkspace({
  renderActivity,
  layoutId,
  onGroupMenu,
  widgets = EMPTY_WIDGETS,
  renderWidget,
  onWidgets,
  onAddWidget,
  onConversationTool,
  visible,
  savedGeometry,
  onGeometry,
  sessions,
  active,
  narrow: screenNarrow,
  renderChat,
  onSelect,
  onClose,
}: Props) {
  const surface = useRef<HTMLDivElement>(null),
    [smallPane, setSmallPane] = useState(false);
  const narrow = screenNarrow || smallPane;
  useLayoutEffect(() => {
    const el = surface.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) setSmallPane(el.clientWidth < 650);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [model, setModel] = useState(() =>
    createConversationModel(savedGeometry, sessions, widgets),
  );
  useLayoutEffect(() => {
    const focus = (event: Event) => {
      const detail = (event as CustomEvent<string | { key: string; layout: string; tab?: string }>)
        .detail;
      if (typeof detail !== 'string' && detail.layout !== layoutId) return;
      const id = typeof detail === 'string' ? detail : detail.tab || detail.key;
      const node = tabs(model).find((node) => node.getId() === id);
      if (!node) return;
      focusConversation(model, id, narrow);
      model.getwindowsMap().get(node.getWindowId())?.window?.focus();
    };
    window.addEventListener('workspace-focus-conversation', focus);
    return () => window.removeEventListener('workspace-focus-conversation', focus);
  }, [model, narrow, layoutId]);
  const lastSaved = useRef(savedGeometry);
  const restoringGeometry = savedGeometry !== lastSaved.current;
  useLayoutEffect(() => {
    if (savedGeometry !== lastSaved.current) {
      lastSaved.current = savedGeometry;
      setModel(createConversationModel(savedGeometry, sessions, widgets));
    }
  }, [savedGeometry, sessions, widgets]);
  const [, render] = useState(0);
  const syncing = useRef(false),
    wasNarrow = useRef(narrow),
    lastActive = useRef(active),
    widgetFocus = useRef(
      widgets.some((w) => w.id === model.getActiveTabset()?.getSelectedNode()?.getId())
        ? model.getActiveTabset()!.getSelectedNode()!.getId()
        : '',
    ),
    knownWidgets = useRef(new Set(widgets.map((w) => w.id)));
  const byId = new Map(sessions.map((s) => [keyOf(s), s]));
  function persist() {
    const value = saveConversationModel(model);
    lastSaved.current = value;
    onGeometry(value);
    try {
      sessionStorage.setItem(LAYOUT_KEY, value);
    } catch {
      /* Storage may be full/disabled; the live layout remains usable. */
    }
  }
  function mutate(fn: () => void, save = true) {
    syncing.current = true;
    try {
      fn();
    } finally {
      syncing.current = false;
    }
    if (save) persist();
  }
  const syncModel = useEffectEvent(mutate);
  const saveModel = useEffectEvent(persist);
  useLayoutEffect(() => {
    const returnWindows = (!visible || narrow) && model.getwindowsMap().size > 1;
    const previousIds = tabs(model)
      .map((n) => n.getId())
      .sort()
      .join('\n');
    syncModel(() => {
      if (!visible || narrow)
        for (const id of [...model.getwindowsMap().keys()])
          if (id !== Model.MAIN_WINDOW_ID) model.doAction(Actions.closeWindow(id));
      syncConversations(model, sessions, widgets);
      const added = widgets.find((w) => !knownWidgets.current.has(w.id));
      if (added) widgetFocus.current = added.id;
      knownWidgets.current = new Set(widgets.map((w) => w.id));
      if (wasNarrow.current && !narrow) {
        const max = model.getMaximizedTabset();
        if (max) model.doAction(Actions.maximizeToggle(max.getId()));
      }
      wasNarrow.current = narrow;
      model.doAction(
        Actions.updateModelAttributes({
          tabSetEnableTabStrip: !narrow,
          tabEnablePopout: !narrow,
          tabEnableDrag: !narrow,
          tabSetEnableDrag: !narrow,
          tabSetEnableDivide: !narrow,
          tabSetEnableMaximize: !narrow,
          enableEdgeDock: !narrow,
          tabSetMinWidth: narrow ? 0 : 260,
          tabSetMinHeight: narrow ? 0 : 220,
        }),
      );
      if (lastActive.current !== active) {
        widgetFocus.current = '';
        lastActive.current = active;
      }
      if (widgetFocus.current && !model.getNodeById(widgetFocus.current)) widgetFocus.current = '';
      focusConversation(model, widgetFocus.current || active, narrow);
    }, false);
    // Restoring remote geometry or local focus must not write it back to other devices.
    if (
      !restoringGeometry &&
      previousIds !==
        tabs(model)
          .map((n) => n.getId())
          .sort()
          .join('\n')
    )
      saveModel();
    if (returnWindows || narrow) render((v) => v + 1);
  }, [sessions, widgets, active, narrow, model, visible, restoringGeometry]);
  function changed(_model: unknown, action: Action) {
    if (syncing.current) return;
    const selected = model.getActiveTabset(action.data.windowId)?.getSelectedNode()?.getId();
    if (action.type === Actions.DELETE_TAB) {
      const remaining = new Set(tabs(model).map((n) => n.getId()));
      const closed = sessions.filter((s) => !remaining.has(keyOf(s))).map(keyOf);
      const next = byId.has(selected || '')
        ? selected
        : tabs(model)
            .find((n) => byId.has(n.getId()))
            ?.getId();
      const remainingWidgets = widgets.filter((w) => remaining.has(w.id));
      if (remainingWidgets.length !== widgets.length) onWidgets?.(remainingWidgets);
      if (narrow && next) mutate(() => focusConversation(model, next, true));
      if (closed.length) onClose(closed, next);
    } else if (
      [
        Actions.SELECT_TAB,
        Actions.SET_ACTIVE_TABSET,
        Actions.MOVE_NODE,
        Actions.MAXIMIZE_TOGGLE,
      ].includes(action.type)
    ) {
      widgetFocus.current = widgets.some((w) => w.id === selected) ? selected! : '';
      if (narrow && selected) mutate(() => focusConversation(model, selected, true));
      const session = selected ? byId.get(selected) : undefined;
      if (session && selected !== active) onSelect(session);
    }
    persist();
    render((v) => v + 1);
  }
  const focusedTab = widgetFocus.current || active;
  useLayoutEffect(() => {
    if (narrow)
      surface.current
        ?.querySelector('.mobileConversationTab.selected')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [narrow, focusedTab, model]);
  function returnTab(id: string) {
    model.doAction(
      Actions.moveNode(
        id,
        model.getFirstTabSet(model.getRoot()).getId(),
        DockLocation.CENTER,
        -1,
        true,
      ),
    );
  }
  const popouts = [...model.getwindowsMap().values()].filter(
    (w) => w.windowId !== Model.MAIN_WINDOW_ID,
  );
  function close(id: string) {
    model.doAction(Actions.deleteTab(id));
  }
  function closePaneButton(ids: string[]) {
    if (ids.length < 2) return null;
    const label = `Close pane and all ${ids.length} tabs`;
    return (
      <button
        key="close-pane"
        className="conversationClose"
        title={label}
        aria-label={label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const owner = e.currentTarget.ownerDocument.defaultView;
          if (!owner?.confirm(`${label}? Chats stay in history and running tasks continue.`))
            return;
          // FlexLayout's deleteTabset skips tabs with custom close controls.
          // Only the final deletion should update the workspace and route.
          mutate(() => ids.slice(0, -1).forEach(close), false);
          close(ids[ids.length - 1]);
        }}
      >
        <CopyX size={15} />
      </button>
    );
  }
  return (
    <div
      className="conversationWorkspace"
      ref={surface}
      onDragStartCapture={(e) => {
        if (!layoutId) return;
        const tab = (e.target as HTMLElement).closest('.flexlayout__tab_button');
        const link =
          (e.target as HTMLElement).closest<HTMLElement>('[data-root-conversation]') ||
          tab?.querySelector<HTMLElement>('[data-root-conversation]');
        if (link)
          startGroupDrag(
            e,
            { layout: layoutId, key: link.dataset.rootConversation!, whole: true },
            true,
          );
      }}
      onDragEndCapture={endGroupDrag}
    >
      {popouts.length > 0 && (
        <div className="popoutWindows">
          <span>Separate windows</span>
          {popouts.map((w) => (
            <button key={w.windowId} onClick={() => w.window?.focus()}>
              {byId.get(w.activeTabSet?.getSelectedNode()?.getId() || '')?.name ||
                'Conversation window'}{' '}
              ↗
            </button>
          ))}
          <button
            onClick={() => {
              for (const w of popouts) model.doAction(Actions.closeWindow(w.windowId));
            }}
          >
            Return all to workspace
          </button>
        </div>
      )}
      {narrow && (
        <div className="mobileConversationTabs">
          <div className="mobileConversationTabScroll">
            {tabs(model).map((node) => {
              const session = byId.get(node.getId()),
                selected = node.getId() === (widgetFocus.current || active);
              return (
                <div
                  key={node.getId()}
                  className={'mobileConversationTab' + (selected ? ' selected' : '')}
                >
                  {session ? (
                    <a
                      className="conversationTabLink"
                      data-root-conversation={keyOf(session)}
                      href={sessionPath(session)}
                      aria-current={selected ? 'page' : undefined}
                      onClick={(e) => {
                        if (ordinaryClick(e)) {
                          e.preventDefault();
                          selectConversationTab(model, node.getId());
                        }
                      }}
                    >
                      {renderActivity ? (
                        renderActivity(session)
                      ) : (
                        <TabActivity sessions={[session]} />
                      )}
                      <ForkIcon session={session} />
                      {tabTitle(session)}
                    </a>
                  ) : (
                    <button
                      className="toolTabName"
                      onClick={() => selectConversationTab(model, node.getId())}
                    >
                      {node.getName()}
                    </button>
                  )}
                  {selected && session && onGroupMenu && (
                    <button
                      className="conversationClose"
                      aria-label={'Manage conversation tab ' + tabTitle(session)}
                      onClick={(e) => onGroupMenu(session, e.currentTarget)}
                    >
                      <MoreHorizontal size={13} />
                    </button>
                  )}
                  {selected && session && onConversationTool && (
                    <button
                      className="conversationClose"
                      aria-label={'Add tools to ' + (session.name || 'conversation')}
                      onClick={() => onConversationTool(session)}
                    >
                      <Wrench size={13} />
                    </button>
                  )}
                  <button
                    className="conversationClose"
                    aria-label={session ? 'Close workspace' : 'Close ' + node.getName() + ' widget'}
                    title={'Close ' + node.getName()}
                    onClick={() => close(node.getId())}
                  >
                    <X size={13} />
                  </button>
                </div>
              );
            })}
          </div>
          {closePaneButton(
            model
              .getNodeById(focusedTab)
              ?.getParent()
              ?.getChildren()
              .map((tab) => tab.getId()) || [],
          )}
          {onAddWidget && (
            <button className="conversationClose" aria-label="Add widget" onClick={onAddWidget}>
              ＋
            </button>
          )}
        </div>
      )}

      <div className="conversationLayout">
        <Layout
          model={model}
          supportsPopout={!narrow}
          popoutURL="/popout.html"
          popoutClassName="conversationWorkspace workspacePopout"
          popoutWindowName="Remote Agent Workspace"
          realtimeResize
          onModelChange={changed}
          onAction={(action) =>
            narrow && action.type === Actions.MAXIMIZE_TOGGLE ? undefined : action
          }
          onRenderTabSet={(node, values) => {
            if (!narrow && node.getType() === 'tabset') {
              const button = closePaneButton(node.getChildren().map((tab) => tab.getId()));
              if (button) values.buttons.push(button);
            }
            if (onAddWidget && !narrow)
              values.stickyButtons.push(
                <button
                  key="add-widget"
                  className="conversationClose"
                  aria-label="Add widget"
                  title="Add widget"
                  onClick={onAddWidget}
                >
                  ＋
                </button>,
              );
            if (
              node.getType() === 'tabset' &&
              !narrow &&
              node.getChildren().length > 1 &&
              !node.getChildren().some((n) => widgets.some((w) => w.id === n.getId()))
            )
              values.buttons.push(
                <button
                  key="popout-group"
                  className="conversationClose"
                  title="Pop out tab group"
                  aria-label="Pop out tab group"
                  onClick={() => model.doAction(Actions.popoutTabset(node.getId()))}
                >
                  <ExternalLink size={14} />
                </button>,
              );
          }}
          factory={(node) => {
            const widget = widgets.find((w) => w.id === node.getId());
            if (widget)
              return (
                <div className="toolWidget" data-widget={widget.id}>
                  {renderWidget?.(widget)}
                </div>
              );
            const session = byId.get(node.getId());
            return session ? (
              <ConversationPane
                session={session}
                renderChat={renderChat}
                focus={() => {
                  if (keyOf(session) !== active) onSelect(session);
                }}
              />
            ) : null;
          }}
          onRenderTab={(node, values) => {
            const session = byId.get(node.getId());
            if (!session) {
              values.content = <span className="toolTabName">{node.getName()}</span>;
              values.buttons.push(
                <button
                  key="close"
                  className="conversationClose"
                  aria-label={'Close ' + node.getName() + ' widget'}
                  onClick={(e) => {
                    e.stopPropagation();
                    close(node.getId());
                  }}
                >
                  <X size={13} />
                </button>,
              );
              return;
            }
            if (onGroupMenu)
              values.buttons.push(
                <button
                  key="group"
                  className="conversationClose"
                  title="Conversation actions"
                  aria-haspopup="dialog"
                  aria-label={'Manage conversation tab ' + tabTitle(session)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onGroupMenu(session, e.currentTarget);
                  }}
                >
                  <MoreHorizontal size={13} />
                </button>,
              );
            if (onConversationTool)
              values.buttons.push(
                <button
                  key="tools"
                  className="conversationClose"
                  aria-label={'Add tools to ' + (session.name || 'conversation')}
                  title="Add tools beside this conversation"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onConversationTool(session);
                  }}
                >
                  <Wrench size={13} />
                </button>,
              );
            values.content = (
              <a
                data-root-conversation={keyOf(session)}
                className="conversationTabLink"
                href={sessionPath(session)}
                draggable={false}
                onAuxClick={(e) => e.stopPropagation()}
                aria-current={node.getId() === active ? 'page' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  if (ordinaryClick(e)) {
                    e.preventDefault();
                    selectConversationTab(model, node.getId());
                  }
                }}
              >
                {renderActivity ? renderActivity(session) : <TabActivity sessions={[session]} />}
                <ForkIcon session={session} />
                {tabTitle(session)}
              </a>
            );
            if (node.isPoppedOut())
              values.buttons.push(
                <button
                  key="return"
                  className="conversationClose"
                  aria-label="Return to workspace"
                  title="Return to workspace"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    returnTab(node.getId());
                  }}
                >
                  <PanelLeftClose size={14} />
                </button>,
              );
            if (!narrow && !node.isPoppedOut())
              values.buttons.push(
                <button
                  key="popout"
                  className="conversationClose"
                  aria-label="Pop out tab"
                  title="Pop out tab"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    model.doAction(Actions.popoutTab(node.getId()));
                  }}
                >
                  <ExternalLink size={14} />
                </button>,
              );
            values.buttons.push(
              <button
                key="close"
                className="conversationClose"
                aria-label="Close workspace"
                title={'Close ' + node.getName()}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  close(node.getId());
                }}
              >
                <X size={13} />
              </button>,
            );
          }}
        />
      </div>
    </div>
  );
}
