import { tabTitle } from '../lib/conversation-layout';
import { TabActivity } from './TabActivity';
import { TabMenu } from './TabMenu';
import { ForkIcon } from './ForkIcon';
import React, { useEffect, useMemo, useState } from 'react';
import type { SavedLayout, useWorkspaces } from '../hooks/useWorkspaces';
import type { Session } from '../lib/types';
import { keyOf } from '../lib/api';
import { groupMembers, groupOwner, workspaceTabs } from '../lib/conversation-groups';
import { ConversationWorkspace } from './ConversationWorkspace';
import { ConversationTools } from './ConversationTools';
import { PanelSlot } from './StablePanels';
export function GroupedConversations({
  layout,
  sessionsByKey,
  state,
  visible,
  narrow,
  onSelect,
  onClose,
  onAddTool,
}: {
  layout: SavedLayout;
  sessionsByKey: ReadonlyMap<string, Session>;
  state: ReturnType<typeof useWorkspaces>;
  visible: boolean;
  narrow: boolean;
  onSelect: (s: Session) => void;
  onClose: (ids: string[], next: string | undefined) => void;
  onAddTool: (key?: string) => void;
}) {
  // Saved workspaces omit previews and can arrive before or after the sidebar.
  // Derive titles on read so a refresh never needs to save a layout.
  const sessions = useMemo(
    () =>
      layout.sessions.map((saved) => {
        const live = sessionsByKey.get(keyOf(saved));
        return live
          ? { ...saved, name: live.name || saved.name, preview: live.preview || saved.preview }
          : saved;
      }),
    [layout.sessions, sessionsByKey],
  );
  const l = { ...layout, sessions };
  const [menu, setMenu] = useState<{
      key: string;
      anchor: HTMLElement;
      mode: 'menu' | 'add' | 'rename' | 'move';
    } | null>(null),
    [name, setName] = useState('');
  useEffect(() => {
    if (!visible || (menu && !l.sessions.some((s) => keyOf(s) === menu.key))) setMenu(null);
  }, [visible, l.sessions, menu]);
  const tabs = useMemo(
      () => workspaceTabs({ sessions: l.sessions, conversationTools: l.conversationTools }),
      [l.sessions, l.conversationTools],
    ),
    active = groupOwner(l, l.active);
  const title = (key: string) => tabs.find((s) => keyOf(s) === key)?.name || 'Conversation';
  return (
    <>
      <ConversationWorkspace
        renderActivity={(s) => (
          <TabActivity
            sessions={l.sessions.filter((member) =>
              groupMembers(l, keyOf(s)).includes(keyOf(member)),
            )}
          />
        )}
        layoutId={l.id}
        onGroupMenu={(s, anchor) => setMenu({ key: keyOf(s), anchor, mode: 'menu' })}
        widgets={l.widgets}
        onWidgets={(value) => state.widgets(l.id, value)}
        onConversationTool={(s) => {
          const actual = l.sessions.find((x) => keyOf(x) === keyOf(s))!;
          onSelect(actual);
          onAddTool(keyOf(s));
        }}
        onAddWidget={() => onAddTool(active || undefined)}
        renderWidget={(w) => <PanelSlot id={state.panelKey(l.id, 'tool:' + w.id)} />}
        visible={visible}
        savedGeometry={l.geometry}
        onGeometry={(value) => state.geometry(l.id, value)}
        sessions={tabs}
        active={active}
        narrow={narrow}
        onSelect={(s) => onSelect(l.sessions.find((x) => keyOf(x) === keyOf(s))!)}
        onClose={(ids, next) =>
          onClose(
            ids.flatMap((id) => groupMembers(l, id)),
            next,
          )
        }
        renderChat={(s, ownerWindow) => {
          const key = keyOf(s),
            actual = l.sessions.find((x) => keyOf(x) === key)!;
          return (
            <GroupContent
              key={key}
              ownerWindow={ownerWindow}
              layout={l}
              anchor={actual}
              state={state}
              narrow={narrow}
              onSelect={onSelect}
              onAdd={() => onAddTool(key)}
            />
          );
        }}
      />
      {menu && (
        <TabMenu viewKey={menu.mode} anchor={menu.anchor} onClose={() => setMenu(null)}>
          <header>
            <h2>{title(menu.key)}</h2>
            <button onClick={() => setMenu(null)}>Close</button>
          </header>
          {menu.mode === 'menu' ? (
            <>
              <button onClick={() => setMenu({ ...menu, mode: 'move' })}>Move to workspace…</button>
              <button onClick={() => setMenu({ ...menu, mode: 'add' })}>
                Add conversation to this tab…
              </button>
              {groupMembers(l, menu.key).length > 1 && (
                <>
                  <button
                    onClick={() => {
                      setName(l.conversationTools?.[menu.key]?.name || title(menu.key));
                      setMenu({ ...menu, mode: 'rename' });
                    }}
                  >
                    Rename group
                  </button>
                  {groupMembers(l, menu.key).map((key) => (
                    <button
                      key={key}
                      onClick={() => {
                        state.detach(l.id, key);
                        setMenu(null);
                      }}
                    >
                      Move {l.sessions.find((s) => keyOf(s) === key)?.name || 'conversation'} to its
                      own tab
                    </button>
                  ))}
                </>
              )}
              <p className="muted groupHelp">
                Hold Shift while dragging a conversation tab into another chat to group them.
                Ordinary dragging splits and rearranges panes.
              </p>
            </>
          ) : menu.mode === 'move' ? (
            <>
              <button onClick={() => setMenu({ ...menu, mode: 'menu' })}>← Back</button>
              {state.catalog?.workspaces
                .filter((w) => !w.layouts.some((x) => x.id === l.id))
                .map((w) => (
                  <button
                    key={w.id}
                    onClick={() => {
                      state.move(l.id, menu.key, w.id);
                      setMenu(null);
                    }}
                  >
                    {w.name}
                  </button>
                ))}
              {state.catalog?.workspaces.length === 1 && (
                <p>Create another workspace with + first.</p>
              )}
              {groupMembers(l, menu.key).length > 1 && (
                <p>This moves the entire tab, including its grouped conversations and tools.</p>
              )}
            </>
          ) : menu.mode === 'rename' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                state.renameGroup(l.id, menu.key, name.trim());
                setMenu(null);
              }}
            >
              <label>
                Group name
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <button className="primary">Save</button>
            </form>
          ) : (
            <>
              <p>Choose an open conversation. Its chat and tools will join this tab.</p>
              {tabs
                .filter((s) => keyOf(s) !== menu.key)
                .map((s) => (
                  <button
                    key={keyOf(s)}
                    onClick={() => {
                      state.group(l.id, keyOf(s), menu.key);
                      setMenu(null);
                    }}
                  >
                    <ForkIcon session={s} />
                    {tabTitle(s)}
                  </button>
                ))}
              {tabs.length < 2 && <p>Open another conversation from Overview first.</p>}
            </>
          )}
        </TabMenu>
      )}
    </>
  );
}
function GroupContent({
  layout: l,
  anchor,
  state,
  narrow,
  onSelect,
  onAdd,
  ownerWindow,
}: {
  ownerWindow: Window;
  layout: SavedLayout;
  anchor: Session;
  state: ReturnType<typeof useWorkspaces>;
  narrow: boolean;
  onSelect: (s: Session) => void;
  onAdd: () => void;
}) {
  const key = keyOf(anchor),
    tools = l.conversationTools?.[key];
  const companions = useMemo(
    () => l.sessions.filter((s) => tools?.members?.includes(keyOf(s))),
    [l.sessions, tools?.members],
  );
  return (
    <ConversationTools
      layoutId={l.id}
      session={anchor}
      companions={companions}
      active={l.active}
      onSelect={onSelect}
      state={tools}
      narrow={narrow}
      onChange={(value) => state.conversationTools(l.id, key, value)}
      onAdd={onAdd}
      onGroup={(source, whole, drop) => state.group(l.id, source, key, whole, drop)}
      onDetach={(id) => state.detach(l.id, id)}
      renderWidget={(w) => <PanelSlot id={state.panelKey(l.id, 'tool:' + w.id)} />}
      renderChat={(s) => (
        <PanelSlot
          id={state.panelKey(l.id, 'chat:' + keyOf(s))}
          ownerWindow={ownerWindow}
          onFocus={() => {
            if (l.active !== keyOf(s)) onSelect(s);
          }}
        />
      )}
    />
  );
}
