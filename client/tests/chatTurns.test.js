import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTimestamp, groupSessionMessagesIntoTurns } from '../src/utils/chatTurns.js';

test('groupSessionMessagesIntoTurns pairs user and assistant messages with citations', () => {
  const messages = [
    {
      messageId: 'msg_u1',
      role: 'user',
      content: 'What is DocPulse?',
      createdAt: '2026-12-16T09:00:00.000Z',
    },
    {
      messageId: 'msg_a1',
      role: 'assistant',
      content: 'DocPulse is a grounded Document Q&A RAG app.',
      citations: [{ documentTitle: 'Overview.pdf', pageNumber: 1, chunkId: 'c1', excerpt: '...' }],
      grounded: true,
      cached: true,
      confidence: 'high',
      createdAt: '2026-12-16T09:00:02.000Z',
    },
    {
      messageId: 'msg_u2',
      role: 'user',
      content: 'Unanswered follow-up?',
      createdAt: '2026-12-16T09:01:00.000Z',
    },
  ];

  const turns = groupSessionMessagesIntoTurns(messages, 'sess_123');
  assert.equal(turns.length, 2);
  assert.equal(turns[0].id, 'msg_a1');
  assert.equal(turns[0].sessionId, 'sess_123');
  assert.equal(turns[0].question, 'What is DocPulse?');
  assert.equal(turns[0].answer, 'DocPulse is a grounded Document Q&A RAG app.');
  assert.equal(turns[0].grounded, true);
  assert.equal(turns[0].cached, true);
  assert.equal(turns[0].citations.length, 1);

  assert.equal(turns[1].question, 'Unanswered follow-up?');
  assert.equal(turns[1].missingAssistant, true);
});

test('formatTimestamp returns empty string for invalid input and formatted string for valid ISO dates', () => {
  assert.equal(formatTimestamp(''), '');
  assert.equal(formatTimestamp('not-a-date'), '');
  assert.ok(formatTimestamp('2026-12-16T09:00:00.000Z').length > 0);
});
