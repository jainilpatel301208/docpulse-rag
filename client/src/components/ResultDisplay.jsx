import { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Quote,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

function formatConfidenceLabel(confidence) {
  if (!confidence) return 'Medium';
  return confidence.charAt(0).toUpperCase() + confidence.slice(1);
}

/**
 * Displays the structured RAG answer, groundedness score, verifiable page/chunk citations,
 * and an expandable retrieved-context inspector.
 */
export default function ResultDisplay({ result }) {
  const [showChunks, setShowChunks] = useState(false);

  if (!result) {
    return (
      <div className="result-empty">
        <div className="result-empty-icon" aria-hidden="true">
          <BookOpen size={26} />
        </div>
        <h3>Ready for grounded Q&amp;A</h3>
        <p>
          Index a PDF or text snippet on the left, enter a question above, and DocPulse will
          retrieve matching chunks and display cited answers here.
        </p>
      </div>
    );
  }

  const isFallback = Boolean(result.unanswerable || result.fallbackTriggered);
  const citations = Array.isArray(result.citations) ? result.citations : [];
  const retrievedChunks = result.retrieval?.retrievedChunks || [];
  const overallScore = result.scoring?.overallScore;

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

          <span className="badge badge-neutral">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Confidence: {formatConfidenceLabel(result.confidence)}</span>
          </span>

          {typeof overallScore === 'number' && (
            <span className="badge badge-info">
              <Sparkles size={14} aria-hidden="true" />
              <span>RAG Score: {Math.round(overallScore * 100)}%</span>
            </span>
          )}
        </div>

        {result.sessionId && (
          <span className="mono session-tag" title="Saved conversation session ID">
            {result.sessionId}
          </span>
        )}
      </div>

      <div className="result-question-echo">
        <span className="result-label">Question</span>
        <p>{result.question}</p>
      </div>

      <div className="result-answer-block">
        <span className="result-label">Answer</span>
        <div className="result-answer-text">{result.answer}</div>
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
            {result.usage.totalTokens ?? 0} tokens
          </span>
          {result.models?.llmModel && (
            <span className="result-metric mono">{result.models.llmModel}</span>
          )}
        </footer>
      )}
    </section>
  );
}
