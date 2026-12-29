import { TabActivity } from './TabActivity';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Actions, Layout, TabSetNode, type Action, type TabNode } from 'flexlayout-react';
import { workspaceDrag, endGroupDrag } from '../lib/group-drag';
import { Layers, MoreHorizontal, Plus, X } from 'lucide-react';
import type { SavedLayout, useWorkspaces } from '../hooks/useWorkspaces';
import {
  createNestedModel,
  saveNestedModel,
  syncNestedModel,
  type DockItem,
} from '../lib/nested-layout';
import { focusConversation } from '../lib/conversation-layout';
import './nested-workspaces.css';

type Kind = 'workspace' | 'layout';
type Edit = {
  kind: Kind;
  action: 'add' | 'rename' | 'delete' | 'duplicate';
  id: string;
  name: string;
};
type DockProps = {
  activity?: (id: string) => React.ReactNode;
  kind: Kind;
  items: DockItem[];
  saved?: string | null;
  active: string;
  narrow: boolean;
  visible: boolean;
  onSelect: (id: string) => void;
  onSave: (value: string) => void;
  onAdd: () => void;
  onMenu: (item: DockItem) => void;
  onDelete: (item: DockItem) => void;
  render: (id: string, visible: boolean) => React.ReactNode;
  status?: React.ReactNode;
  dropTarget?: string;
  navigation?: React.ReactNode;
};
function NestedDock({
  activity,
  kind,
  items,
  saved,
  active,
  narrow,
  visible,
  onSelect,
  onSave,
  onAdd,
  onMenu,
  onDelete,
  render,
  status,
  dropTarget,
  navigation,
}: DockProps) {
  const [model, setModel] = useState(() => createNestedModel(narrow ? null : saved, items)),
    [, redraw] = useState(0);
  const last = useRef(saved),
    syncing = useRef(false),
    wasNarrow = useRef(narrow);
  // Mobile presents every workspace in the existing tab row; desktop splits stay saved.
  useLayoutEffect(() => {
    if (saved !== last.current || narrow !== wasNarrow.current) {
      last.current = saved;
      wasNarrow.current = narrow;
      setModel(createNestedModel(narrow ? null : saved, items));
    }
  }, [saved, narrow, items]);
  useLayoutEffect(() => {
    syncing.current = true;
    try {
      syncNestedModel(model, items);
      model.doAction(
        Actions.updateModelAttributes({
          tabEnableDrag: !narrow,
          tabSetEnableDrag: !narrow,
          tabSetEnableDivide: !narrow,
          enableEdgeDock: !narrow,
          tabSetMinWidth: narrow ? 0 : 280,
          tabSetMinHeight: narrow ? 0 : 180,
          tabSetEnableMaximize: !narrow,
        }),
      );
      if (active) focusConversation(model, active, narrow);
    } finally {
      syncing.current = false;
    }
    // Restoring, selecting or mounting a nested model must not create server writes.
    // Structural edits are saved only from onModelChange below.
    redraw((v) => v + 1);
  }, [model, items, active, narrow]);
  function changed(_model: unknown, action: Action) {
    if (syncing.current) return;
    if ([Actions.SELECT_TAB, Actions.SET_ACTIVE_TABSET, Actions.MOVE_NODE].includes(action.type)) {
      const selected = model.getActiveTabset()?.getSelectedNode()?.getId();
      if (selected && selected !== active) onSelect(selected);
    }
    if (
      !narrow &&
      [Actions.MOVE_NODE, Actions.ADJUST_WEIGHTS, Actions.ADJUST_BORDER_SPLIT].includes(action.type)
    ) {
      const snapshot = saveNestedModel(model);
      last.current = snapshot;
      onSave(snapshot);
    }
    redraw((v) => v + 1);
  }
  return (
    <div className={'nestedDock ' + kind + 'Dock'} data-dock={kind}>
      <div className="nestedDockSurface">
        <Layout
          model={model}
          realtimeResize
          onModelChange={changed}
          onAction={(action) =>
            narrow && action.type === Actions.MAXIMIZE_TOGGLE ? undefined : action
          }
          factory={(node: TabNode) => (
            <div className="nestedDockContent" data-container-id={node.getId()}>
              {render(node.getId(), visible && node.isVisible())}
            </div>
          )}
          onRenderTab={(node, values) => {
            const item = items.find((i) => i.id === node.getId());
            if (!item) return;
            values.leading = kind === 'workspace' ? <Layers size={13} /> : undefined;
            values.content = (
              <span
                className={'nestedTabName' + (dropTarget === item.id ? ' workspaceDropTarget' : '')}
                data-kind={kind}
                data-id={item.id}
                data-active={active === item.id}
                onDoubleClick={() => onMenu(item)}
              >
                {activity?.(item.id)}
                {item.name}
              </span>
            );
            values.buttons.push(
              <button
                key="menu"
                className="nestedTabButton"
                aria-label={'Manage ' + kind + ' ' + item.name}
                title={'Manage ' + kind}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onMenu(item);
                }}
              >
                <MoreHorizontal size={13} />
              </button>,
            );
            if (items.length > 1)
              values.buttons.push(
                <button
                  key="close"
                  className="nestedTabButton"
                  aria-label={'Close ' + kind + ' ' + item.name}
                  title={'Close ' + kind}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item);
                  }}
                >
                  <X size={12} />
                </button>,
              );
          }}
          onRenderTabSet={(node, values) => {
            if (node instanceof TabSetNode) {
              if (node === (model.getMaximizedTabset() || model.getFirstTabSet(model.getRoot())))
                values.leading = navigation;
              values.stickyButtons.push(
                <button
                  key="add"
                  className="nestedTabButton nestedAdd"
                  aria-label={'Add ' + kind}
                  title={'Add ' + kind}
                  onClick={onAdd}
                >
                  <Plus size={15} />
                </button>,
              );
              if (status)
                values.buttons.push(
                  <span key="status" className="nestedSync">
                    {status}
                  </span>,
                );
            }
          }}
        />
      </div>
    </div>
  );
}
export function NestedWorkspaces({
  state,
  narrow,
  renderLayout,
  navigation,
  support,
}: {
  navigation?: React.ReactNode;
  support?: React.ReactNode;
  state: ReturnType<typeof useWorkspaces>;
  narrow: boolean;
  renderLayout: (layout: SavedLayout, visible: boolean) => React.ReactNode;
}) {
  const [edit, setEdit] = useState<Edit | null>(null),
    [menu, setMenu] = useState<{ kind: Kind; item: DockItem } | null>(null),
    [name, setName] = useState('');
  const [dropTarget, setDropTarget] = useState('');
  useLayoutEffect(() => {
    const clear = () => setDropTarget('');
    window.addEventListener('workspace-group-drag-end', clear);
    return () => window.removeEventListener('workspace-group-drag-end', clear);
  }, []);
  const remembered = useRef(new Map<string, string>());
  const c = state.catalog;
  if (!c)
    return (
      <div className="empty">
        {navigation}
        {state.error || 'Loading shared workspaces…'}
      </div>
    );
  if (state.workspace && state.layout) remembered.current.set(state.workspace.id, state.layout.id);
  function begin(kind: Kind, action: Edit['action'], item: DockItem) {
    setMenu(null);
    setName(action === 'rename' ? item.name : action === 'duplicate' ? item.name + ' copy' : '');
    setEdit({ kind, action, id: item.id, name: item.name });
  }
  function chooseWorkspace(id: string) {
    const w = c!.workspaces.find((w) => w.id === id);
    if (w)
      state.choose(
        w.layouts.find((l) => l.id === remembered.current.get(id))?.id || w.layouts[0].id,
      );
  }
  function target(e: React.DragEvent) {
    const drag = workspaceDrag(e);
    if (!drag) return;
    const el = e.target as HTMLElement,
      tab = el
        .closest('.flexlayout__tab_button')
        ?.querySelector<HTMLElement>('.nestedTabName[data-kind="workspace"]');
    const id =
      tab?.dataset.id || el.closest<HTMLElement>('[data-workspace-drop]')?.dataset.workspaceDrop;
    const w = c!.workspaces.find((w) => w.id === id);
    return w && !w.layouts.some((l) => l.id === drag.layout) ? { w, drag } : undefined;
  }
  return (
    <div
      className="nestedWorkspaces"
      data-drop-workspace={dropTarget || undefined}
      onDragOverCapture={(e) => {
        const t = target(e);
        setDropTarget(t?.w.id || '');
        if (t) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
        }
      }}
      onDragLeaveCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget('');
      }}
      onDropCapture={(e) => {
        const t = target(e);
        if (t) {
          e.preventDefault();
          e.stopPropagation();
          state.move(t.drag.layout, t.drag.key, t.w.id);
          endGroupDrag();
        }
        setDropTarget('');
      }}
    >
      {state.error && (
        <div className="error" role="alert">
          {state.error}
          <button onClick={() => void state.loadSaved()}>Load saved workspaces</button>
        </div>
      )}
      <NestedDock
        activity={(id) => (
          <TabActivity
            sessions={
              c.workspaces.find((w) => w.id === id)?.layouts.flatMap((l) => l.sessions) || []
            }
          />
        )}
        navigation={navigation}
        dropTarget={dropTarget}
        kind="workspace"
        items={c.workspaces}
        saved={c.geometry}
        active={state.workspace?.id || ''}
        narrow={narrow}
        visible
        onSave={(value) => state.containerGeometry(null, value)}
        onSelect={chooseWorkspace}
        onAdd={() => begin('workspace', 'add', { id: state.workspace!.id, name: '' })}
        onMenu={(item) => setMenu({ kind: 'workspace', item })}
        onDelete={(item) => begin('workspace', 'delete', item)}
        status={
          <>
            {support}
            <span
              className={support ? 'supportSync' : ''}
              role="status"
              data-sync={state.error ? 'error' : state.saving ? 'saving' : 'saved'}
            >
              {state.error ? 'Sync paused' : state.saving ? 'Saving…' : 'Saved across devices'}
            </span>
          </>
        }
        render={(id, visible) => {
          const w = c.workspaces.find((w) => w.id === id);
          if (!w) return null;
          const l = w.layouts[0];
          return (
            <div
              className={'nestedConversation' + (dropTarget === w.id ? ' workspaceDropTarget' : '')}
              data-workspace-drop={w.id}
              data-layout-id={l.id}
            >
              {renderLayout(l, visible)}
            </div>
          );
        }}
      />
      {menu && (
        <div className="modalBackdrop" onClick={() => setMenu(null)}>
          <section
            className="modal nestedMenu"
            role="dialog"
            aria-label={'Manage ' + menu.kind}
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2>{menu.item.name}</h2>
              <button onClick={() => setMenu(null)}>Close</button>
            </header>
            {menu.kind === 'layout' && (
              <button onClick={() => begin(menu.kind, 'duplicate', menu.item)}>
                Duplicate layout
              </button>
            )}
            <button onClick={() => begin(menu.kind, 'rename', menu.item)}>
              Rename {menu.kind}
            </button>
            <button
              disabled={
                menu.kind === 'workspace'
                  ? c.workspaces.length === 1
                  : c.workspaces.find((w) => w.layouts.some((l) => l.id === menu.item.id))!.layouts
                      .length === 1
              }
              onClick={() => begin(menu.kind, 'delete', menu.item)}
            >
              Delete {menu.kind}
            </button>
          </section>
        </div>
      )}
      {edit && (
        <div className="modalBackdrop">
          <form
            className="modal"
            onSubmit={(e) => {
              e.preventDefault();
              state.manage(edit.kind, edit.action, name.trim(), edit.id);
              setEdit(null);
            }}
          >
            <h2>
              {edit.action === 'add'
                ? 'New'
                : edit.action === 'duplicate'
                  ? 'Duplicate'
                  : edit.action === 'delete'
                    ? 'Delete'
                    : 'Rename'}{' '}
              {edit.kind}
            </h2>
            {edit.action === 'delete' ? (
              <p>
                Remove “{edit.name}” and its saved arrangement? Your Codex conversations remain
                available in Overview.
              </p>
            ) : (
              <label>
                Name
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            <div className="toolbar">
              <button type="button" onClick={() => setEdit(null)}>
                Cancel
              </button>
              <button className="primary" disabled={edit.action !== 'delete' && !name.trim()}>
                {edit.action === 'delete' ? 'Delete' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
