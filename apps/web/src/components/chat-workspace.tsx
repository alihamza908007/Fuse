"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import MarkdownMessage from "./markdown-message";
import CommandPalette from "./command-palette";
import ThemeControl from "./theme-control";

type Conversation = { id: string; title: string; updatedAt: string; groupId?: string | null; active?: boolean; _count?: { messages: number } };
type ConversationGroup = { id: string; name: string; updatedAt: string; conversationCount: number };
type Message = { id: string; role: "USER" | "ASSISTANT" | "SYSTEM"; content: string; createdAt: string; modelName?: string | null };
type RunState = { id: string; status: "queued" | "running" | "completed" | "failed" | "cancelled"; error?: string | null; messages: Message[] };
type ChatSkill = { id: string; slug: string; name: string; description: string; source: string; enabled: boolean };
type ConfirmDelete = { kind: "group" | "chat"; id: string; name: string };

async function readApiError(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  return typeof body?.error?.message === "string" && body.error.message ? body.error.message : fallback;
}

export default function ChatWorkspace() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [groups, setGroups] = useState<ConversationGroup[]>([]);
  const [searchResults, setSearchResults] = useState<Conversation[]>([]);
  const [search, setSearch] = useState("");
  const [searchRevision, setSearchRevision] = useState(0);
  const [panelNotice, setPanelNotice] = useState("");
  const [groupFormOpen, setGroupFormOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDelete | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const confirmReturnFocusRef = useRef<HTMLElement | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [streamText, setStreamText] = useState("");
  const [activity, setActivity] = useState("");
  const [ollamaOnline, setOllamaOnline] = useState<boolean | null>(null);
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskInstruction, setTaskInstruction] = useState("");
  const [taskNotice, setTaskNotice] = useState("");
  const [taskCreating, setTaskCreating] = useState(false);
  const [enabledSkills, setEnabledSkills] = useState<ChatSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [matchedSkills, setMatchedSkills] = useState<Array<{ slug: string; name: string }>>([]);
  const [chatsOpen, setChatsOpen] = useState(false);
  const chatsToggleRef = useRef<HTMLButtonElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const refreshConversations = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/conversations", { cache: "no-store" });
      if (!response.ok) {
        setConversations([]);
        setNotice("Conversations are temporarily unavailable. Check that the local database is running.");
        return;
      }
      setConversations(await response.json());
    } catch {
      setConversations([]);
      setNotice("Conversations are temporarily unavailable. Check that the local database is running.");
    }
  }, []);

  const refreshGroups = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/conversation-groups", { cache: "no-store" });
      if (!response.ok) {
        setGroups([]);
        setPanelNotice("Groups are temporarily unavailable.");
        return;
      }
      setGroups(await response.json());
      setPanelNotice("");
    } catch {
      setGroups([]);
      setPanelNotice("Groups are temporarily unavailable.");
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshConversations(), refreshGroups()]);
    setSearchRevision((revision) => revision + 1);
  }, [refreshConversations, refreshGroups]);

  const openConversation = useCallback(async (id: string) => {
    try {
      const response = await fetch(`/api/v1/conversations/${id}`, { cache: "no-store" });
      if (response.status === 404) {
        setNotice("Conversation not found.");
        return;
      }
      if (!response.ok) {
        setNotice("This conversation is temporarily unavailable. Try again once the local database is running.");
        return;
      }
      const data = await response.json() as { messages: Message[]; active?: boolean; runs?: Array<{ id: string }> };
      const latestRunId = typeof data.runs?.[0]?.id === "string" ? data.runs[0].id : null;
      const activeRunId = data.active ? latestRunId : null;
      setConversationId(id);
      setMessages(data.messages);
      setNotice("");
      setBusy(activeRunId !== null);
      setRunId(activeRunId);
      setStreamText("");
      setActivity("");
      setMatchedSkills([]);
    } catch {
      setNotice("This conversation is temporarily unavailable. Try again once the local database is running.");
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    fetch("/api/v1/status", { cache: "no-store" }).then((response) => response.ok ? response.json() : null).then((data) => setOllamaOnline(data?.ollamaReachable ?? false)).catch(() => setOllamaOnline(false));
  }, [refreshAll]);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("conversation");
    if (id && id.length <= 100) void openConversation(id);
  }, [openConversation]);
  useEffect(() => {
    fetch("/api/v1/skills", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data: { skills?: ChatSkill[] } | null) => {
        setEnabledSkills((data?.skills ?? []).filter((skill) => skill.enabled));
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const query = search.trim();
    if (!query) { setSearchResults([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/v1/conversations/search?q=${encodeURIComponent(query)}`, { cache: "no-store", signal: controller.signal });
        if (response.ok) setSearchResults(await response.json());
      } catch {
        if (!controller.signal.aborted) setSearchResults([]);
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, searchRevision]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, streamText, busy]);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (confirmDelete) {
        event.preventDefault();
        closeConfirm();
        return;
      }
      if (openMenuId) {
        event.preventDefault();
        setOpenMenuId(null);
        return;
      }
      if (!chatsOpen) return;
      event.preventDefault();
      setChatsOpen(false);
      chatsToggleRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chatsOpen, confirmDelete, openMenuId]);

  useEffect(() => {
    if (confirmDelete) confirmCancelRef.current?.focus();
  }, [confirmDelete]);

  useEffect(() => {
    if (!runId) return;
    let active = true;
    const events = new EventSource(`/api/v1/runs/${runId}/events`);
    events.addEventListener("update", (event) => {
      if (!active) return;
      const state = JSON.parse((event as MessageEvent<string>).data) as RunState;
      setMessages(state.messages);
      if (["completed", "failed", "cancelled"].includes(state.status)) {
        active = false;
        events.close();
        setBusy(false);
        setRunId(null);
        setStreamText("");
        setActivity("");
        setNotice(state.error ?? (state.status === "failed" ? "The run failed." : ""));
        void refreshConversations();
      }
    });
    events.addEventListener("message.delta", (event) => {
      if (!active) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as { content?: string };
      if (data.content) setStreamText((current) => current + data.content);
    });
    events.addEventListener("tool.started", (event) => {
      if (!active) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as { name?: string };
      if (data.name) setActivity(`Using ${data.name.replace(/_/g, " ")}…`);
    });
    events.addEventListener("tool.result", (event) => {
      if (!active) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as { summary?: string };
      if (data.summary) setActivity(data.summary);
    });
    events.addEventListener("plan.created", (event) => {
      if (!active) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as { goal?: string };
      if (data.goal) setActivity(`Planning: ${data.goal}`);
    });
    events.addEventListener("skill.matched", (event) => {
      if (!active) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as { slug?: string; name?: string };
      const slug = data.slug;
      const name = data.name;
      if (slug && name) {
        setMatchedSkills((current) => current.some((skill) => skill.slug === slug) ? current : [...current, { slug, name }]);
      }
    });
    events.addEventListener("error", () => {
      if (!active) return;
      active = false;
      events.close();
      setBusy(false);
      setRunId(null);
      setStreamText("");
      setActivity("");
      setNotice("The live run connection was interrupted. Your conversation remains saved.");
    });
    return () => {
      active = false;
      events.close();
    };
  }, [runId, refreshConversations]);

  async function createConversation() {
    const response = await fetch("/api/v1/conversations", { method: "POST" });
    if (!response.ok) { setNotice("Could not create a conversation."); return; }
    const conversation = await response.json() as Conversation;
    await refreshConversations();
    setChatsOpen(false);
    setSearch("");
    setConversationId(conversation.id);
    setMessages([]);
    setNotice("");
    setBusy(false);
    setRunId(null);
    setStreamText("");
    setActivity("");
    setMatchedSkills([]);
  }

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || busy) return;
    let target = conversationId;
    if (!target) {
      const created = await fetch("/api/v1/conversations", { method: "POST" });
      if (!created.ok) { setNotice("Could not create a conversation."); return; }
      const conversation = await created.json() as Conversation;
      target = conversation.id;
      setConversationId(target);
    }
    setDraft("");
    setNotice("");
    setBusy(true);
    setStreamText("");
    setActivity("");
    setMatchedSkills([]);
    const response = await fetch(`/api/v1/conversations/${target}/messages`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, skills: selectedSkills })
    });
    if (!response.ok) {
      setBusy(false);
      setNotice((await response.json().catch(() => null))?.error ?? "Could not send this message.");
      setDraft(content);
      return;
    }
    const result = await response.json() as { userMessage: Message; run: { id: string } };
    setMessages((current) => [...current, result.userMessage]);
    setRunId(result.run.id);
    setSelectedSkills([]);
    await refreshConversations();
  }

  async function stopRun() {
    if (!runId) return;
    setActivity("Stopping…");
    try {
      const response = await fetch(`/api/v1/runs/${runId}`, { method: "DELETE" });
      if (!response.ok) {
        setActivity("");
        setNotice("Could not stop this run. Check that the local service is running.");
      }
    } catch {
      setActivity("");
      setNotice("Could not stop this run. Check that the local service is running.");
    }
  }

  async function regenerate(messageId: string) {
    if (!conversationId || busy) return;
    setBusy(true);
    setNotice("");
    setStreamText("");
    setActivity("");
    setMatchedSkills([]);
    const response = await fetch(`/api/v1/conversations/${conversationId}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId })
    });
    if (!response.ok) {
      setBusy(false);
      setNotice((await response.json().catch(() => null))?.error ?? "Could not regenerate this response.");
      return;
    }
    const result = await response.json() as { run: { id: string } };
    setRunId(result.run.id);
  }

  async function startTask(event: FormEvent) {
    event.preventDefault();
    const instruction = taskInstruction.trim();
    if (!instruction || !conversationId || taskCreating) return;
    setTaskCreating(true);
    setTaskNotice("");
    try {
      const lastMessage = [...messages].reverse().find((message) => message.role !== "SYSTEM");
      const response = await fetch("/api/v1/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction,
          conversationId,
          ...(lastMessage ? { sourceMessageId: lastMessage.id } : {})
        })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setTaskNotice(body?.error?.message ?? "Could not start the task.");
        return;
      }
      setTaskOpen(false);
      setTaskInstruction("");
      window.location.href = "/tasks";
    } finally {
      setTaskCreating(false);
    }
  }

  function toggleSkill(slug: string) {
    setSelectedSkills((current) => current.includes(slug) ? current.filter((item) => item !== slug) : [...current, slug]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(); }
  }

  async function createGroup(event: FormEvent) {
    event.preventDefault();
    const name = groupName.trim();
    if (!name) {
      setPanelNotice("Group name must be between 1 and 60 characters.");
      return;
    }
    try {
      const response = await fetch("/api/v1/conversation-groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      });
      if (!response.ok) {
        setPanelNotice(await readApiError(response, "Could not save the group."));
        return;
      }
      setGroupName("");
      setGroupFormOpen(false);
      setPanelNotice("");
      await refreshAll();
    } catch {
      setPanelNotice("Could not save the group.");
    }
  }

  function startRenameGroup(group: ConversationGroup) {
    setRenamingGroupId(group.id);
    setRenameValue(group.name);
    setPanelNotice("");
  }

  async function saveRenameGroup(event: FormEvent, group: ConversationGroup) {
    event.preventDefault();
    const name = renameValue.trim();
    if (!name) {
      setPanelNotice("Group name must be between 1 and 60 characters.");
      return;
    }
    try {
      const response = await fetch(`/api/v1/conversation-groups/${group.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      });
      if (!response.ok) {
        setPanelNotice(await readApiError(response, "Could not save the group."));
        return;
      }
      setRenamingGroupId(null);
      setRenameValue("");
      setPanelNotice("");
      await refreshAll();
    } catch {
      setPanelNotice("Could not save the group.");
    }
  }

  function requestDelete(kind: "chat" | "group", id: string, name: string) {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const chatActionsToggle = kind === "chat"
      ? Array.from(document.querySelectorAll<HTMLElement>("button")).find(
          (element) => element.getAttribute("aria-label") === `Chat actions for ${name}`
        ) ?? null
      : null;
    confirmReturnFocusRef.current = chatActionsToggle ?? active;
    setOpenMenuId(null);
    setConfirmError("");
    setConfirmDelete({ kind, id, name });
  }

  function restoreConfirmFocus() {
    const target = confirmReturnFocusRef.current;
    confirmReturnFocusRef.current = null;
    if (target?.isConnected) target.focus();
    else chatsToggleRef.current?.focus();
  }

  function closeConfirm(restoreFocus = true) {
    setConfirmDelete(null);
    setConfirmError("");
    if (restoreFocus) window.requestAnimationFrame(restoreConfirmFocus);
  }

  async function confirmDeleteAction() {
    if (!confirmDelete || confirmBusy) return;
    const target = confirmDelete;
    setConfirmBusy(true);
    setConfirmError("");
    try {
      const url = target.kind === "group"
        ? `/api/v1/conversation-groups/${target.id}`
        : `/api/v1/conversations/${target.id}`;
      const response = await fetch(url, { method: "DELETE" });
      if (!response.ok) {
        const fallback = target.kind === "group" ? "Could not delete the group." : "Could not delete this conversation.";
        setConfirmError(await readApiError(response, fallback));
        return;
      }
      closeConfirm(false);
      if (target.kind === "group") {
        setSearchResults((current) => current.map((conversation) => (
          conversation.groupId === target.id ? { ...conversation, groupId: null } : conversation
        )));
      }
      if (target.kind === "chat") {
        setSearchResults((current) => current.filter((conversation) => conversation.id !== target.id));
      }
      if (target.kind === "chat" && conversationId === target.id) {
        setConversationId(null);
        setMessages([]);
        setDraft("");
        setNotice("");
        setBusy(false);
        setRunId(null);
        setStreamText("");
        setActivity("");
        setMatchedSkills([]);
        if (new URLSearchParams(window.location.search).has("conversation")) {
          const url = new URL(window.location.href);
          url.searchParams.delete("conversation");
          window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
        }
      }
      await refreshAll();
      window.requestAnimationFrame(restoreConfirmFocus);
    } catch {
      setConfirmError(target.kind === "group" ? "Could not delete the group." : "Could not delete this conversation.");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function moveConversation(conversation: Conversation, groupId: string | null) {
    setPanelNotice("");
    try {
      const response = await fetch(`/api/v1/conversations/${conversation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId })
      });
      if (!response.ok) {
        setPanelNotice(await readApiError(response, "Could not move this conversation."));
        return;
      }
      setOpenMenuId(null);
      setSearchResults((current) => current.map((item) => (
        item.id === conversation.id ? { ...item, groupId } : item
      )));
      await refreshAll();
    } catch {
      setPanelNotice("Could not move this conversation.");
    }
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const focusables = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]'
    )).filter((element) => element.offsetParent !== null);
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function toggleSection(key: string) {
    setCollapsedSections((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const visibleMessages = messages.filter((message) => message.role !== "SYSTEM");
  const listedConversations = search.trim() ? searchResults : conversations;
  const searching = search.trim().length > 0;
  const ungroupedConversations = conversations.filter(
    (conversation) => !conversation.groupId || !groups.some((group) => group.id === conversation.groupId)
  );

  function renderConversationRow(conversation: Conversation) {
    const menuOpen = openMenuId === conversation.id;
    return (
      <div className="conversation-row" key={conversation.id}>
        <button
          type="button"
          className={`conversation-link ${conversation.id === conversationId ? "selected" : ""}`}
          aria-label={conversation.active ? `${conversation.title} — active run` : conversation.title}
          onClick={() => { setChatsOpen(false); setSearch(""); setOpenMenuId(null); void openConversation(conversation.id); }}
        >
          <span className="conversation-icon" aria-hidden="true">◌</span>
          <span className="conversation-title">{conversation.title}</span>
          {conversation.active && <span className="conversation-dot" aria-hidden="true" title="Active run" />}
        </button>
        <button
          type="button"
          className="conversation-actions-toggle"
          aria-label={`Chat actions for ${conversation.title}`}
          aria-expanded={menuOpen}
          onClick={() => setOpenMenuId(menuOpen ? null : conversation.id)}
        >
          ⋯
        </button>
        {menuOpen && (
          <div className="conversation-actions-menu">
            <label className="conversation-move-label">
              <span>Move to group</span>
              <select
                aria-label={`Move ${conversation.title} to group`}
                value={conversation.groupId ?? ""}
                onChange={(event) => void moveConversation(conversation, event.target.value || null)}
              >
                <option value="">Ungrouped</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="conversation-delete-action"
              onClick={() => requestDelete("chat", conversation.id, conversation.title)}
            >
              Delete chat
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
    <a className="skip-link" href="#main">Skip to content</a>
    <main id="main" tabIndex={-1} className="workspace">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">F</span><span>FUSE</span></div>
        <button className="new-chat" onClick={() => void createConversation()}><span>＋</span> New conversation</button>
        <div className={`sidebar-chats ${chatsOpen ? "open" : ""}`}>
          <button
            type="button"
            ref={chatsToggleRef}
            className="sidebar-chats-toggle"
            aria-expanded={chatsOpen}
            aria-controls="chat-history-panel"
            aria-label={`Recent chats (${conversations.length})`}
            onClick={() => setChatsOpen((open) => !open)}
          >
            <span className="conversation-icon" aria-hidden="true">◌</span>
            <span className="sidebar-chats-toggle-text">Recent chats ({conversations.length})</span>
            <span className="sidebar-chats-chevron" aria-hidden="true">{chatsOpen ? "▾" : "▸"}</span>
          </button>
          <div id="chat-history-panel" className="chat-history-panel" hidden={!chatsOpen}>
            <div className="chat-search-row">
              <input className="conversation-search" aria-label="Search conversations" placeholder="Search conversations…" value={search} onChange={(event) => setSearch(event.target.value)} />
              {!searching && !groupFormOpen && (
                <button type="button" className="chat-group-new" onClick={() => { setGroupFormOpen(true); setPanelNotice(""); setGroupName(""); }}>New group</button>
              )}
            </div>
            {!searching && groupFormOpen && (
              <form className="chat-group-form chat-group-toolbar" onSubmit={createGroup}>
                <input
                  aria-label="Group name"
                  placeholder="Group name"
                  maxLength={60}
                  value={groupName}
                  onChange={(event) => setGroupName(event.target.value)}
                  autoFocus
                />
                <button type="submit" className="chat-group-form-primary">Create group</button>
                <button type="button" className="chat-group-form-secondary" onClick={() => { setGroupFormOpen(false); setGroupName(""); }}>Cancel</button>
              </form>
            )}
            {panelNotice && <p className="panel-notice" role="alert">{panelNotice}</p>}
            <nav className="conversation-list" aria-label="Conversations">
              {searching ? (
                <>
                  {listedConversations.map(renderConversationRow)}
                  {listedConversations.length === 0 && <p className="empty-sidebar">No matching conversations.</p>}
                </>
              ) : (
                <>
                  {groups.map((group) => {
                    const collapsed = collapsedSections.has(group.id);
                    const groupConversations = conversations.filter((conversation) => conversation.groupId === group.id);
                    const renaming = renamingGroupId === group.id;
                    return (
                      <section key={group.id} className="chat-group-section" aria-label={`Group ${group.name}`}>
                        <div className="chat-group-header">
                          <button
                            type="button"
                            className="chat-group-toggle"
                            aria-label={`${group.name} (${group.conversationCount})`}
                            aria-expanded={!collapsed}
                            onClick={() => toggleSection(group.id)}
                          >
                            <span className="conversation-title">{group.name} ({group.conversationCount})</span>
                            <span className="chat-group-chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
                          </button>
                          <button type="button" className="chat-group-action" aria-label={`Rename group ${group.name}`} onClick={() => startRenameGroup(group)}>✎</button>
                          <button type="button" className="chat-group-action" aria-label={`Delete group ${group.name}`} onClick={() => requestDelete("group", group.id, group.name)}>×</button>
                        </div>
                        {renaming && (
                          <form className="chat-group-form" onSubmit={(event) => void saveRenameGroup(event, group)}>
                            <input
                              aria-label={`Rename group ${group.name}`}
                              maxLength={60}
                              value={renameValue}
                              onChange={(event) => setRenameValue(event.target.value)}
                              autoFocus
                            />
                            <button type="submit" className="chat-group-form-primary">Save group</button>
                            <button type="button" className="chat-group-form-secondary" onClick={() => { setRenamingGroupId(null); setRenameValue(""); }}>Cancel</button>
                          </form>
                        )}
                        {!collapsed && groupConversations.map(renderConversationRow)}
                        {!collapsed && groupConversations.length === 0 && <p className="chat-group-empty">No conversations in this group.</p>}
                      </section>
                    );
                  })}
                  <section className="chat-group-section" aria-label="Ungrouped">
                    {(() => {
                      const collapsed = collapsedSections.has("__ungrouped__");
                      return (
                        <>
                          <div className="chat-group-header">
                            <button
                              type="button"
                              className="chat-group-toggle"
                              aria-label={`Ungrouped (${ungroupedConversations.length})`}
                              aria-expanded={!collapsed}
                              onClick={() => toggleSection("__ungrouped__")}
                            >
                              <span className="conversation-title">Ungrouped ({ungroupedConversations.length})</span>
                              <span className="chat-group-chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
                            </button>
                          </div>
                          {!collapsed && ungroupedConversations.map(renderConversationRow)}
                          {!collapsed && ungroupedConversations.length === 0 && <p className="chat-group-empty">No ungrouped conversations.</p>}
                        </>
                      );
                    })()}
                  </section>
                  {conversations.length === 0 && <p className="empty-sidebar">Your conversations will appear here.</p>}
                </>
              )}
            </nav>
          </div>
        </div>
        <div className="side-links"><a className="setup-link" href="/tasks"><span>▤</span> Tasks</a><a className="setup-link" href="/skills"><span>✦</span> Skills</a><a className="setup-link" href="/command-center"><span>◉</span> Command Center</a><a className="setup-link" href="/memory"><span>◈</span> Memory</a><a className="setup-link" href="/automation"><span>◌</span> Automation</a><a className="setup-link" href="/models"><span aria-hidden="true">▦</span> Models</a><a className="setup-link" href="/settings"><span aria-hidden="true">⚙</span> Settings</a><a className="setup-link" href="/setup"><span>⚙</span> Setup</a></div>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <div><div className="eyebrow">PERSONAL WORKSPACE</div><h1>{conversationId ? conversations.find((item) => item.id === conversationId)?.title ?? "Conversation" : "A little more continuity."}</h1></div>
          <div className="chat-header-actions">
            {conversationId && messages.length > 0 && (
              <button type="button" className="subtle-button" onClick={() => { setTaskOpen((open) => !open); setTaskNotice(""); }}>
                ▤ Start task
              </button>
            )}
            <div className={`local-badge ${ollamaOnline === false ? "offline" : ""}`} role="status" aria-live="polite"><span /> {ollamaOnline === null ? "Checking local service" : ollamaOnline ? "Ollama connected" : "Ollama offline"}</div>
            <ThemeControl compact />
          </div>
        </header>
        {taskOpen && (
          <form className="task-spawn" onSubmit={startTask}>
            <p className="setup-eyebrow">DURABLE TASK</p>
            <p>Turn this conversation into a background task. FUSE freezes the context at the latest message and runs it step by step.</p>
            <textarea
              aria-label="Task instruction"
              placeholder="What should FUSE do with this conversation? e.g. Write the agreed plan to plan.md"
              value={taskInstruction}
              onChange={(event) => setTaskInstruction(event.target.value)}
              rows={2}
            />
            {taskNotice && <p className="notice" role="alert">{taskNotice}</p>}
            <div className="task-spawn-actions">
              <button type="button" className="subtle-button" onClick={() => setTaskOpen(false)}>Cancel</button>
              <button type="submit" className="task-primary" disabled={!taskInstruction.trim() || taskCreating}>
                {taskCreating ? "Starting…" : "Start task"}
              </button>
            </div>
          </form>
        )}
        <div className="message-scroll" aria-live="polite">
          {messages.length === 0 ? (
            <div className="welcome">
              <div className="welcome-orb">✳</div>
              <p className="eyebrow">YOUR LOCAL AI WORKSPACE</p>
              <h2>What are we working on?</h2>
              <p>FUSE keeps your conversations and working context on this machine.</p>
              <div className="prompt-hints"><button onClick={() => setDraft("Help me think through a project I'm working on.")}>Think through a project <span>↗</span></button><button onClick={() => setDraft("Help me organize my next steps.")}>Organize next steps <span>↗</span></button></div>
            </div>
          ) : (
            <div className="thread">
              {visibleMessages.map((message, index) => (
                <article key={message.id} className={`message message-${message.role.toLowerCase()}`}>
                  <div className="avatar">{message.role === "USER" ? "B" : "F"}</div>
                  <div className="message-body">
                    <div className="message-author">{message.role === "USER" ? "You" : "FUSE"}</div>
                    <div className="message-content">{message.role === "ASSISTANT" ? <MarkdownMessage content={message.content} /> : message.content}</div>
                    {message.role === "ASSISTANT" && !busy && index === visibleMessages.length - 1 && (
                      <button type="button" className="regenerate-button" onClick={() => void regenerate(message.id)}>↻ Regenerate</button>
                    )}
                  </div>
                </article>
              ))}
              {streamText && (
                <article className="message message-assistant">
                  <div className="avatar">F</div>
                  <div className="message-body"><div className="message-author">FUSE</div><div className="message-content"><MarkdownMessage content={streamText} /></div></div>
                </article>
              )}
              {busy && <div className="thinking"><span className="thinking-dots"><i /><i /><i /></span> {activity || (streamText ? "Responding" : "FUSE is thinking")}</div>}
              {matchedSkills.length > 0 && (
                <div className="matched-skills" aria-live="polite" aria-label="Matched skills">
                  {matchedSkills.map((skill) => <span key={skill.slug} className="matched-skill">✦ {skill.name}</span>)}
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
        {notice && <p className="notice" role="alert">{notice}</p>}
        <form className="composer-wrap" onSubmit={sendMessage}>
          {enabledSkills.length > 0 && (
            <div className="composer-skills" aria-label="Skills for this message">
              <span className="composer-skills-label">Skills</span>
              {enabledSkills.map((skill) => (
                <button
                  key={skill.slug}
                  type="button"
                  className={`skill-chip ${selectedSkills.includes(skill.slug) ? "selected" : ""}`}
                  onClick={() => toggleSkill(skill.slug)}
                  aria-pressed={selectedSkills.includes(skill.slug)}
                  title={skill.description}
                >
                  {skill.name}
                </button>
              ))}
            </div>
          )}
          <div className="composer"><textarea aria-label="Message FUSE" placeholder="Message FUSE…" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleKeyDown} rows={1} disabled={busy} /><div className="composer-bottom"><span>Enter to send · Shift + Enter for a new line</span>{busy ? <button type="button" className="stop-button" onClick={() => void stopRun()}>Stop</button> : <button aria-label="Send message" className="send-button" type="submit" disabled={!draft.trim()}>↑</button>}</div></div>
          <p className="privacy-note">Your prompts stay on this device and are sent only to your local Ollama instance.</p>
        </form>
      </section>
    </main>
    {confirmDelete && (
      <div className="chat-confirm-backdrop">
        <div
          className="chat-confirm-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="chat-confirm-title"
          aria-describedby="chat-confirm-description"
          onKeyDown={handleDialogKeyDown}
        >
          <h2 id="chat-confirm-title">
            {confirmDelete.kind === "group" ? `Delete group "${confirmDelete.name}"?` : `Delete chat "${confirmDelete.name}"?`}
          </h2>
          <p id="chat-confirm-description">
            {confirmDelete.kind === "group"
              ? "Chats in this group will move to Ungrouped. Chats are not deleted."
              : "This permanently deletes the chat and its messages. This cannot be undone."}
          </p>
          {confirmError && <p className="chat-confirm-error" role="alert">{confirmError}</p>}
          <div className="chat-confirm-actions">
            <button type="button" ref={confirmCancelRef} className="subtle-button" onClick={() => closeConfirm()}>Cancel</button>
            <button type="button" className="danger-button" onClick={() => void confirmDeleteAction()} disabled={confirmBusy}>
              {confirmDelete.kind === "group" ? "Delete group" : "Delete chat"}
            </button>
          </div>
        </div>
      </div>
    )}
    <CommandPalette />
    </>
  );
}
