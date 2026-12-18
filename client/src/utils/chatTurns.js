/**
 * Pairs sequential user + assistant ChatSession messages into normalized
 * turn objects compatible with ResultDisplay.
 */
export function groupSessionMessagesIntoTurns(messages = [], sessionId = null) {
  if (!Array.isArray(messages) || messages.length === 0) return [];

  const turns = [];
  let pendingUserMessage = null;

  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'user') {
      if (pendingUserMessage) {
        turns.push({
          id: pendingUserMessage.messageId || `turn-${turns.length}`,
          sessionId,
          question: pendingUserMessage.content || '',
          answer: '',
          citations: [],
          confidence: null,
          unanswerable: false,
          fallbackTriggered: false,
          grounded: false,
          createdAt: pendingUserMessage.createdAt || null,
          missingAssistant: true,
        });
      }
      pendingUserMessage = msg;
      continue;
    }

    if (msg.role === 'assistant') {
      turns.push({
        id: msg.messageId || pendingUserMessage?.messageId || `turn-${turns.length}`,
        sessionId,
        question: pendingUserMessage?.content || '',
        answer: msg.content || '',
        citations: Array.isArray(msg.citations) ? msg.citations : [],
        confidence: msg.confidence ?? null,
        unanswerable: Boolean(msg.unanswerable),
        fallbackTriggered: Boolean(msg.fallbackTriggered),
        cached: Boolean(msg.cached),
        grounded: Boolean(msg.grounded),
        scoring: msg.scoring ?? null,
        retrieval: msg.retrieval ?? null,
        usage: msg.usage ?? null,
        models: msg.models ?? null,
        createdAt: msg.createdAt || pendingUserMessage?.createdAt || null,
      });
      pendingUserMessage = null;
    }
  }

  if (pendingUserMessage) {
    turns.push({
      id: pendingUserMessage.messageId || `turn-${turns.length}`,
      sessionId,
      question: pendingUserMessage.content || '',
      answer: '',
      citations: [],
      confidence: null,
      unanswerable: false,
      fallbackTriggered: false,
      grounded: false,
      createdAt: pendingUserMessage.createdAt || null,
      missingAssistant: true,
    });
  }

  return turns;
}

/**
 * Formats an ISO timestamp into a concise, readable local date/time label.
 */
export function formatTimestamp(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
