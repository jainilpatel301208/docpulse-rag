import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Loader2,
  Quote,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { formatTimestamp } from '../utils/chatTurns';

function formatConfidenceLabel(confidence) {
  if (!confidence) return 'Medium';
  return confidence.charAt(0).toUpperCase() + confidence.slice(1);
}

function getStageBadgeText(stage) {
  if (stage === 'cache_hit') return 'Cache Hit…';
  if (stage === 'retrieving') return 'Searching Chunks…';
  if (stage === 'generating') return 'Generating Answer…';
  if (stage === 'streaming') return 'Streaming Answer…';
  return 'Thinking…';
}

/**
 * Displays a grounded RAG Q&A turn (either live-streaming as tokens arrive or finalized)
 * with stage loading indicators, error recovery, source citations, and chunk inspector.
 */
export default function ResultDisplay({
  result,
  streaming = false,
  loadingStage = null,
  pendingQuestion = '',
  error = '',
  onRetry = null,
  hideEmptyState = false,
}) {
  const [showChunks, setShowChunks] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyAnswer = async () => {
    if (!result?.answer || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(result.answer);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  if (error && !streaming && !result) {
    return (
      <section className="result-card result-card--error" role="alert" aria-label="Answer error">
        <div className="alert alert-error">
          <AlertCircle size={18} className="alert-icon" aria-hidden="true" />
          <div className="alert-body">
            <strong>Could not generate an answer</strong>
            <p>{error}</p>
          </div>
        </div>
        {typeof onRetry === 'function' && (
          <div className="result-error-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
              <RotateCw size={15} aria-hidden="true" />
              <span>Retry Question</span>
            </button>
          </div>
        )}
      </section>
    );
  }

  if (streaming) {
    const activeQuestion = pendingQuestion || result?.question || '';
    const partialAnswer = result?.answer || '';
    const retrievalPreview = result?.retrieval || null;

    return (
      <section
        className="result-card result-card--streaming"
        aria-label="Generating answer"
        aria-live="polite"
        aria-busy="true"
      >
        <div className="result-status-bar">
          <div className="result-badges">
            <span className="badge badge-info">
              <Loader2 size={14} className="spin" aria-hidden="true" />
              <span>{getStageBadgeText(loadingStage?.stage)}</span>
            </span>

            {retrievalPreview && typeof retrievalPreview.matchedCount === 'number' && (
              <span className="badge badge-neutral">
                <Sparkles size={14} aria-hidden="true" />
                <span>
                  {retrievalPreview.matchedCount} chunk
                  {retrievalPreview.matchedCount === 1 ? '' : 's'} matched
                </span>
              </span>
            )}
          </div>
        </div>

        {activeQuestion && (
          <div className="result-question-echo">
            <span className="result-label">Question</span>
            <p>{activeQuestion}</p>
          </div>
        )}

        <div className="stage-progress-bar" role="status">
          <span className="stage-progress-dot" aria-hidden="true" />
          <span>
            {loadingStage?.message || 'Retrieving relevant context from your documents…'}
          </span>
        </div>

        <div className="result-answer-block">
          <span className="result-label">Answer (live)</span>
          {partialAnswer ? (
            <div className="result-answer-text">
              {partialAnswer}
              <span className="streaming-cursor" aria-hidden="true" />
            </div>
          ) : (
            <div className="answer-skeleton" aria-hidden="true">
              <div className="skeleton-line skeleton-line--lg" />
              <div className="skeleton-line skeleton-line--md" />
              <div className="skeleton-line skeleton-line--sm" />
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!result) {
    if (hideEmptyState) return null;
    return (
      <div className="result-empty">
        <div className="result-empty-icon" aria-hidden="true">
          <BookOpen size={26} />
        </div>
        <h3>Ready for grounded Q&amp;A</h3>
        <p>
          Index a PDF or text snippet on the left, enter a question above, and DocPulse will
          retrieve matching chunks and stream cited answers here as they arrive.
        </p>
      </div>
    );
  }

  const isFallback = Boolean(result.unanswerable || result.fallbackTriggered);
  const citations = Array.isArray(result.citations) ? result.citations : [];
  const retrievedChunks = result.retrieval?.retrievedChunks || [];
  const overallScore = result.scoring?.overallScore;
  const formattedTime = formatTimestamp(result.createdAt);

  return (
    <section className="result-card" aria-label="Answer and citations">
      <div className="result-status-bar">
        <div className="result-badges">
          <span className={`badge ${isFallback ? 'badge-warning' : 'badge-success'}`}>
            {isFallback ? (
              <AlertTriangle size={14} aria-hidden="true" />
            ) : (
              <CheckCircle2 size={14} aria-hidden="true" />
            )}
            <span>{isFallback ? 'Not Found in Sources' : 'Grounded Answer'}</span>
          </span>

          {result.confidence && (
            <span className="badge badge-neutral">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Confidence: {formatConfidenceLabel(result.confidence)}</span>
            </span>
          )}

          {typeof overallScore === 'number' && (
            <span className="badge badge-info">
              <Sparkles size={14} aria-hidden="true" />
              <span>RAG Score: {Math.round(overallScore * 100)}%</span>
            </span>
          )}

          {result.cached && (
            <span
              className="badge badge-info"
              title="Served from response cache without calling the LLM"
            >
              <Zap size={14} aria-hidden="true" />
              <span>
                Cached
                {result.usage?.savedTokens ? ` · ${result.usage.savedTokens} tokens saved` : ''}
              </span>
            </span>
          )}

          {result.guardrails?.hallucinationBlocked && (
            <span
              className="badge badge-warning"
              title="Post-generation check blocked an ungrounded claim"
            >
              <AlertTriangle size={14} aria-hidden="true" />
              <span>Hallucination Blocked</span>
            </span>
          )}

          {!result.guardrails?.hallucinationBlocked && result.guardrails?.groundingWarning && (
            <span
              className="badge badge-warning"
              title="Low overlap detected between answer and cited excerpts"
            >
              <AlertTriangle size={14} aria-hidden="true" />
              <span>Low Grounding</span>
            </span>
          )}
        </div>

        <div className="result-meta-right">
          {formattedTime && <span className="result-timestamp">{formattedTime}</span>}
          {result.sessionId && (
            <span className="mono session-tag" title="Saved conversation session ID">
              {result.sessionId}
            </span>
          )}
          {result.answer && (
            <button
              type="button"
              className="btn-copy"
              onClick={handleCopyAnswer}
              aria-label="Copy answer text"
              title="Copy answer"
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
        </div>
      </div>

      {result.question && (
        <div className="result-question-echo">
          <span className="result-label">Question</span>
          <p>{result.question}</p>
        </div>
      )}

      <div className="result-answer-block">
        <span className="result-label">Answer</span>
        <div className="result-answer-text">
          {result.answer || 'No assistant response recorded for this turn.'}
        </div>
      </div>

      <div className="citations-section">
        <div className="citations-header">
          <h3 className="citations-title">
            Source Citations <span className="count-badge">{citations.length}</span>
          </h3>
        </div>

        {citations.length === 0 ? (
          <p className="field-hint">
            No supporting citations were returned — DocPulse avoided guessing beyond your documents.
          </p>
        ) : (
          <div className="citations-grid">
            {citations.map((cit, idx) => (
              <article key={`${cit.chunkId || idx}-${idx}`} className="citation-card">
                <div className="citation-meta">
                  <span className="citation-doc-title">{cit.documentTitle || 'Document'}</span>
                  <div className="citation-pills">
                    <span className="pill">Page {cit.pageNumber ?? 1}</span>
                    {cit.chunkId && <span className="pill mono">{cit.chunkId}</span>}
                    {typeof cit.similarity === 'number' && (
                      <span className="pill pill-blue">
                        {Math.round(cit.similarity * 100)}% match
                      </span>
                    )}
                    {cit.verified === true && (
                      <span className="pill pill-verified">Verified excerpt</span>
                    )}
                  </div>
                </div>
                {cit.excerpt && (
                  <blockquote className="citation-excerpt">
                    <Quote size={13} className="citation-quote-icon" aria-hidden="true" />
                    <span>{cit.excerpt}</span>
                  </blockquote>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {retrievedChunks.length > 0 && (
        <div className="retrieval-inspector">
          <button
            type="button"
            className="inspector-toggle"
            onClick={() => setShowChunks((prev) => !prev)}
            aria-expanded={showChunks}
          >
            <span>
              Retrieved Context Chunks ({retrievedChunks.length} of{' '}
              {result.retrieval?.candidateCount ?? retrievedChunks.length} searched)
            </span>
            {showChunks ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>

          {showChunks && (
            <div className="chunk-preview-list">
              {retrievedChunks.map((chunk) => (
                <div key={chunk.chunkId} className="chunk-preview-item">
                  <div className="chunk-preview-meta">
                    <strong>{chunk.documentTitle}</strong>
                    <span className="mono">
                      Page {chunk.pageNumber} · {chunk.chunkId} ·{' '}
                      {Math.round((chunk.similarity || 0) * 100)}% cosine
                    </span>
                  </div>
                  <p className="chunk-preview-text">{chunk.contentPreview}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {result.usage && (
        <footer className="result-footer">
          <span className="result-metric">
            <Clock size={13} aria-hidden="true" />
            <span>{result.usage.totalLatencyMs ?? 0} ms</span>
          </span>
          <span className="result-metric mono">
            {result.cached
              ? `0 billed tokens (${result.usage.savedTokens ?? 0} saved)`
              : `${result.usage.totalTokens ?? 0} tokens`}
          </span>
          {result.guardrails?.contextTruncated && (
            <span className="result-metric">Context capped</span>
          )}
          {result.models?.llmModel && (
            <span className="result-metric mono">{result.models.llmModel}</span>
          )}
        </footer>
      )}
    </section>
  );
}
