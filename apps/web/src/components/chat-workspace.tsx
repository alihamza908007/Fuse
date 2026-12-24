"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import MarkdownMessage from "./markdown-message";
import CommandPalette from "./command-palette";
import ThemeControl from "./theme-control";

type Conversation = { id: string; title: string; updatedAt: string; active?: boolean; _count?: { messages: number } };
type Message = { id: string; role: "USER" | "ASSISTANT" | "SYSTEM"; content: string; createdAt: string; modelName?: string | null };
type RunState = { id: string; status: "queued" | "running" | "completed" | "failed" | "cancelled"; error?: string | null; messages: Message[] };
type ChatSkill = { id: string; slug: string; name: string; description: string; source: string; enabled: boolean };

export default function ChatWorkspace() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [searchResults, setSearchResults] = useState<Conversation[]>([]);
  const [search, setSearch] = useState("");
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
    void refreshConversations();
    fetch("/api/v1/status", { cache: "no-store" }).then((response) => response.ok ? response.json() : null).then((data) => setOllamaOnline(data?.ollamaReachable ?? false)).catch(() => setOllamaOnline(false));
  }, [refreshConversations]);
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
  }, [search]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, streamText, busy]);
  useEffect(() => {
    if (!chatsOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setChatsOpen(false);
      chatsToggleRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chatsOpen]);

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

  const visibleMessages = messages.filter((message) => message.role !== "SYSTEM");
  const listedConversations = search.trim() ? searchResults : conversations;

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
            <input className="conversation-search" aria-label="Search conversations" placeholder="Search conversations…" value={search} onChange={(event) => setSearch(event.target.value)} />
            <nav className="conversation-list" aria-label="Conversations">
              {listedConversations.map((conversation) => (
                <button
                  key={conversation.id}
                  className={`conversation-link ${conversation.id === conversationId ? "selected" : ""}`}
                  aria-label={conversation.active ? `${conversation.title} — active run` : conversation.title}
                  onClick={() => { setChatsOpen(false); setSearch(""); void openConversation(conversation.id); }}
                >
                  <span className="conversation-icon">◌</span><span className="conversation-title">{conversation.title}</span>
                  {conversation.active && <span className="conversation-dot" aria-hidden="true" title="Active run" />}
                </button>
              ))}
              {listedConversations.length === 0 && <p className="empty-sidebar">{search.trim() ? "No matching conversations." : "Your conversations will appear here."}</p>}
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
    <CommandPalette />
    </>
  );
}
