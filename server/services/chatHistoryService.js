import crypto from 'crypto';
import { isDatabaseConnected } from '../config/db.js';
import ChatSession from '../models/ChatSession.js';
import { escapeRegex } from '../utils/validation.js';

const memorySessions = new Map();

/**
 * Generates a compact URL-safe chat session identifier.
 */
export function createSessionId() {
  return `sess_${crypto.randomBytes(6).toString('hex')}`;
}

function createMessageId() {
  return `msg_${crypto.randomBytes(6).toString('hex')}`;
}

function normalizeUserId(userId) {
  if (userId === undefined || userId === null) return null;
  const str = String(userId).trim();
  return str || null;
}

function deriveSessionTitle(question) {
  const cleaned = String(question || 'New Q&A Session')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 80) return cleaned;
  return `${cleaned.slice(0, 77).trim()}...`;
}

function toIsoString(value) {
  if (value instanceof Date) return value.toISOString();
  return value || new Date().toISOString();
}

function mergeUniqueIds(existing = [], incoming = []) {
  const seen = new Set(Array.isArray(existing) ? existing.map(String) : []);
  for (const id of Array.isArray(incoming) ? incoming : []) {
    if (id !== undefined && id !== null && String(id).trim()) {
      seen.add(String(id).trim());
    }
  }
  return Array.from(seen);
}

function formatMessage(msg) {
  return {
    messageId: msg.messageId,
    role: msg.role,
    content: msg.content,
    citations: Array.isArray(msg.citations) ? msg.citations : [],
    grounded: msg.grounded ?? null,
    unanswerable: msg.unanswerable ?? null,
    fallbackTriggered: msg.fallbackTriggered ?? null,
    cached: Boolean(msg.cached),
    confidence: msg.confidence ?? null,
    scoring: msg.scoring ?? null,
    models: msg.models ?? null,
    usage: msg.usage ?? null,
    retrieval: msg.retrieval ?? null,
    createdAt: toIsoString(msg.createdAt),
  };
}

function toSessionSummary(session) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');

  return {
    sessionId: session.sessionId,
    userId: session.userId ? String(session.userId) : null,
    title: session.title,
    documentIds: Array.isArray(session.documentIds) ? session.documentIds : [],
    messageCount: messages.length,
    turnCount: Math.floor(messages.length / 2),
    lastQuestion: lastUserMsg?.content || null,
    lastAnswerPreview: lastAssistantMsg?.content
      ? lastAssistantMsg.content.slice(0, 160)
      : null,
    lastGrounded: lastAssistantMsg?.grounded ?? null,
    lastMessageAt: toIsoString(session.lastMessageAt),
    createdAt: toIsoString(session.createdAt),
    updatedAt: toIsoString(session.updatedAt || session.lastMessageAt),
  };
}

function toSessionDetail(session) {
  const messages = Array.isArray(session.messages) ? session.messages.map(formatMessage) : [];
  return {
    ...toSessionSummary(session),
    messages,
  };
}

/**
 * Persists a Q&A turn (user question + grounded RAG answer) into a user's ChatSession.
 * Returns `{ session, userMessage, assistantMessage }` or `{ unauthorizedSession: true }`.
 */
export async function saveChatTurn({
  userId,
  sessionId = null,
  question,
  documentIds = [],
  ragResult,
}) {
  const scopedUserId = normalizeUserId(userId);
  const now = new Date();

  const userMessage = {
    messageId: createMessageId(),
    role: 'user',
    content: question,
    citations: [],
    grounded: null,
    unanswerable: null,
    fallbackTriggered: null,
    confidence: null,
    scoring: null,
    models: null,
    usage: null,
    retrieval: null,
    createdAt: now,
  };

  const assistantMessage = {
    messageId: createMessageId(),
    role: 'assistant',
    content: ragResult?.answer || '',
    citations: Array.isArray(ragResult?.citations) ? ragResult.citations : [],
    grounded: ragResult?.grounded ?? false,
    unanswerable: ragResult?.unanswerable ?? false,
    fallbackTriggered: ragResult?.fallbackTriggered ?? false,
    cached: Boolean(ragResult?.cached),
    confidence: ragResult?.confidence ?? 'low',
    scoring: ragResult?.scoring ?? null,
    models: ragResult?.models ?? null,
    usage: ragResult?.usage ?? null,
    retrieval: ragResult?.retrieval ?? null,
    createdAt: new Date(now.getTime() + 1),
  };

  const targetSessionId = sessionId || createSessionId();

  if (isDatabaseConnected()) {
    const existing = await ChatSession.findOne({ sessionId: targetSessionId });

    if (existing) {
      if (String(existing.userId) !== scopedUserId) {
        return { unauthorizedSession: true };
      }

      existing.messages.push(userMessage, assistantMessage);
      existing.documentIds = mergeUniqueIds(existing.documentIds, documentIds);
      existing.lastMessageAt = assistantMessage.createdAt;
      await existing.save();

      return {
        session: toSessionSummary(existing),
        userMessage: formatMessage(userMessage),
        assistantMessage: formatMessage(assistantMessage),
      };
    }

    const created = await ChatSession.create({
      sessionId: targetSessionId,
      userId: scopedUserId,
      title: deriveSessionTitle(question),
      documentIds: mergeUniqueIds([], documentIds),
      messages: [userMessage, assistantMessage],
      lastMessageAt: assistantMessage.createdAt,
    });

    return {
      session: toSessionSummary(created),
      userMessage: formatMessage(userMessage),
      assistantMessage: formatMessage(assistantMessage),
    };
  }

  const existingMemory = memorySessions.get(targetSessionId);
  if (existingMemory) {
    if (String(existingMemory.userId) !== scopedUserId) {
      return { unauthorizedSession: true };
    }
    existingMemory.messages.push(userMessage, assistantMessage);
    existingMemory.documentIds = mergeUniqueIds(existingMemory.documentIds, documentIds);
    existingMemory.lastMessageAt = assistantMessage.createdAt.toISOString();
    existingMemory.updatedAt = assistantMessage.createdAt.toISOString();

    return {
      session: toSessionSummary(existingMemory),
      userMessage: formatMessage(userMessage),
      assistantMessage: formatMessage(assistantMessage),
    };
  }

  const newSession = {
    sessionId: targetSessionId,
    userId: scopedUserId,
    title: deriveSessionTitle(question),
    documentIds: mergeUniqueIds([], documentIds),
    messages: [userMessage, assistantMessage],
    lastMessageAt: assistantMessage.createdAt.toISOString(),
    createdAt: now.toISOString(),
    updatedAt: assistantMessage.createdAt.toISOString(),
  };

  memorySessions.set(targetSessionId, newSession);

  return {
    session: toSessionSummary(newSession),
    userMessage: formatMessage(userMessage),
    assistantMessage: formatMessage(assistantMessage),
  };
}

/**
 * Lists saved chat sessions owned by `userId`, ordered newest activity first.
 */
export async function listChatSessions({ userId, search = '', page = 1, limit = 10 } = {}) {
  const scopedUserId = normalizeUserId(userId);
  const normalizedSearch = typeof search === 'string' ? search.trim() : '';

  if (isDatabaseConnected()) {
    const filter = { userId: scopedUserId };
    if (normalizedSearch) {
      const pattern = new RegExp(escapeRegex(normalizedSearch), 'i');
      filter.$or = [{ title: pattern }, { 'messages.content': pattern }];
    }

    const totalSessions = await ChatSession.countDocuments(filter);
    const totalPages = Math.ceil(totalSessions / limit) || 1;
    const skip = (page - 1) * limit;

    const sessions = await ChatSession.find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit);

    const items = sessions.map(toSessionSummary);
    return {
      sessions: items,
      count: items.length,
      pagination: {
        page,
        limit,
        totalSessions,
        totalPages,
        hasMore: page < totalPages,
      },
    };
  }

  const lowerSearch = normalizedSearch.toLowerCase();
  const all = Array.from(memorySessions.values())
    .filter((s) => String(s.userId) === scopedUserId)
    .filter((s) => {
      if (!lowerSearch) return true;
      return (
        s.title.toLowerCase().includes(lowerSearch) ||
        s.messages.some((m) => String(m.content || '').toLowerCase().includes(lowerSearch))
      );
    })
    .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());

  const totalSessions = all.length;
  const totalPages = Math.ceil(totalSessions / limit) || 1;
  const skip = (page - 1) * limit;
  const items = all.slice(skip, skip + limit).map(toSessionSummary);

  return {
    sessions: items,
    count: items.length,
    pagination: {
      page,
      limit,
      totalSessions,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

/**
 * Retrieves a single saved chat session with full messages and citations, scoped to `userId`.
 */
export async function getChatSessionById(sessionId, { userId } = {}) {
  const cleanId = String(sessionId || '').trim();
  const scopedUserId = normalizeUserId(userId);

  if (isDatabaseConnected()) {
    const session = await ChatSession.findOne({ sessionId: cleanId, userId: scopedUserId });
    return session ? toSessionDetail(session) : null;
  }

  const session = memorySessions.get(cleanId);
  if (!session || String(session.userId) !== scopedUserId) {
    return null;
  }
  return toSessionDetail(session);
}

/**
 * Deletes a single saved chat session, strictly scoped to `userId`.
 */
export async function deleteChatSessionById(sessionId, { userId } = {}) {
  const cleanId = String(sessionId || '').trim();
  const scopedUserId = normalizeUserId(userId);

  if (isDatabaseConnected()) {
    const session = await ChatSession.findOne({ sessionId: cleanId, userId: scopedUserId });
    if (!session) return null;
    const summary = toSessionSummary(session);
    await ChatSession.deleteOne({ sessionId: cleanId, userId: scopedUserId });
    return summary;
  }

  const session = memorySessions.get(cleanId);
  if (!session || String(session.userId) !== scopedUserId) {
    return null;
  }
  memorySessions.delete(cleanId);
  return toSessionSummary(session);
}

/**
 * Clears all chat sessions from the in-memory fallback store (used by automated tests).
 */
export function clearChatHistoryStore() {
  memorySessions.clear();
}
