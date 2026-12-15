import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import DocumentInputPanel from '../components/DocumentInputPanel';
import ResultDisplay from '../components/ResultDisplay';
import { chatApi, documentsApi } from '../services/api';
import { MAX_QUESTION_LENGTH, validateQuestionInput } from '../utils/validation';

const SAMPLE_QUESTIONS = [
  'Summarize the key points in my uploaded documents.',
  'What constraints, limits, or rules are stated in the document?',
  'Which exact sections support the main conclusion?',
];

/**
 * Day 24 Core Screen:
 * Two-column Document Q&A workbench with document input/selection on the left
 * and question composer + grounded citation result display on the right.
 */
export default function WorkspacePage() {
  const [documents, setDocuments] = useState([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [docsError, setDocsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDocumentIds, setSelectedDocumentIds] = useState([]);

  const [question, setQuestion] = useState('');
  const [questionError, setQuestionError] = useState('');
  const [topK, setTopK] = useState(4);
  const [minSimilarity, setMinSimilarity] = useState(0.2);
  const [showSettings, setShowSettings] = useState(false);

  const [activeSessionId, setActiveSessionId] = useState(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');
  const [latestResult, setLatestResult] = useState(null);

  const fetchDocuments = useCallback(async (search = '') => {
    setLoadingDocs(true);
    setDocsError('');
    try {
      const res = await documentsApi.list({ search, limit: 30 });
      const items = res?.data?.documents || [];
      setDocuments(items);
    } catch (err) {
      setDocsError(err.message || 'Unable to load your indexed documents.');
    } finally {
      setLoadingDocs(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDocuments(searchQuery);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, fetchDocuments]);

  const handleToggleDocument = (documentId) => {
    setSelectedDocumentIds((prev) =>
      prev.includes(documentId)
        ? prev.filter((id) => id !== documentId)
        : [...prev, documentId]
    );
  };

  const handleDocumentUploaded = (doc) => {
    setDocuments((prev) => [doc, ...prev.filter((item) => item.documentId !== doc.documentId)]);
    setSelectedDocumentIds((prev) =>
      prev.includes(doc.documentId) ? prev : [doc.documentId, ...prev]
    );
    setAskError('');
  };

  const handleDocumentDeleted = (documentId) => {
    setDocuments((prev) => prev.filter((doc) => doc.documentId !== documentId));
    setSelectedDocumentIds((prev) => prev.filter((id) => id !== documentId));
  };

  const scopeSummary = useMemo(() => {
    if (documents.length === 0) {
      return 'No indexed documents yet — upload or paste a document first.';
    }
    if (selectedDocumentIds.length === 0) {
      return `Searching across all ${documents.length} indexed document${documents.length === 1 ? '' : 's'}.`;
    }
    return `Searching ${selectedDocumentIds.length} selected document${selectedDocumentIds.length === 1 ? '' : 's'}.`;
  }, [documents.length, selectedDocumentIds.length]);

  const handleAskSubmit = async (e) => {
    e.preventDefault();
    const validationErr = validateQuestionInput(question);
    if (validationErr) {
      setQuestionError(validationErr);
      return;
    }

    if (documents.length === 0) {
      setAskError('Please upload or paste a document on the left before asking a question.');
      return;
    }

    setAsking(true);
    setAskError('');
    setQuestionError('');

    try {
      const res = await chatApi.ask({
        question,
        documentIds: selectedDocumentIds.length > 0 ? selectedDocumentIds : undefined,
        sessionId: activeSessionId,
        topK,
        minSimilarity,
      });
      const data = res?.data || null;
      setLatestResult(data);
      if (data?.sessionId) {
        setActiveSessionId(data.sessionId);
      }
    } catch (err) {
      setAskError(err.message || 'Unable to generate an answer right now.');
    } finally {
      setAsking(false);
    }
  };

  const handleStartNewThread = () => {
    setActiveSessionId(null);
    setLatestResult(null);
    setAskError('');
  };

  return (
    <div className="workspace-container">
      <div className="workspace-grid">
        <DocumentInputPanel
          documents={documents}
          loadingDocs={loadingDocs}
          docsError={docsError}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedDocumentIds={selectedDocumentIds}
          onToggleDocument={handleToggleDocument}
          onClearSelection={() => setSelectedDocumentIds([])}
          onDocumentUploaded={handleDocumentUploaded}
          onDocumentDeleted={handleDocumentDeleted}
        />

        <section className="workspace-main" aria-label="Question input and result display">
          <div className="panel">
            <div className="panel-header">
              <div>
                <h1 className="panel-title">2. Ask Your Documents</h1>
                <p className="panel-subtitle">{scopeSummary}</p>
              </div>

              <div className="header-actions">
                {activeSessionId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleStartNewThread}
                    title="Start a new Q&A session"
                  >
                    <RotateCcw size={15} aria-hidden="true" />
                    <span>New Thread</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowSettings((prev) => !prev)}
                  aria-expanded={showSettings}
                >
                  <SlidersHorizontal size={15} aria-hidden="true" />
                  <span>Retrieval</span>
                </button>
              </div>
            </div>

            {showSettings && (
              <div className="settings-drawer">
                <div className="setting-item">
                  <label htmlFor="setting-topk" className="field-label">
                    Top-K Chunks ({topK})
                  </label>
                  <input
                    id="setting-topk"
                    type="range"
                    min={1}
                    max={10}
                    step={1}
                    value={topK}
                    onChange={(e) => setTopK(Number(e.target.value))}
                  />
                </div>
                <div className="setting-item">
                  <label htmlFor="setting-min-sim" className="field-label">
                    Min Similarity ({minSimilarity.toFixed(2)})
                  </label>
                  <input
                    id="setting-min-sim"
                    type="range"
                    min={0}
                    max={0.8}
                    step={0.05}
                    value={minSimilarity}
                    onChange={(e) => setMinSimilarity(Number(e.target.value))}
                  />
                </div>
              </div>
            )}

            <form className="form-stack-compact" onSubmit={handleAskSubmit} noValidate>
              {askError && (
                <div className="alert alert-error" role="alert">
                  <AlertCircle size={17} className="alert-icon" aria-hidden="true" />
                  <span>{askError}</span>
                </div>
              )}

              <div className="field">
                <div className="label-row">
                  <label htmlFor="rag-question-input" className="field-label">
                    Your Question
                  </label>
                  <span className="char-counter mono">
                    {question.trim().length}/{MAX_QUESTION_LENGTH}
                  </span>
                </div>
                <textarea
                  id="rag-question-input"
                  rows={3}
                  className={`textarea${questionError ? ' input-error' : ''}`}
                  placeholder="Ask anything grounded in your uploaded documents (e.g., How does JWT auth protect uploaded chunks?)"
                  value={question}
                  onChange={(e) => {
                    setQuestion(e.target.value);
                    if (questionError) setQuestionError('');
                    if (askError) setAskError('');
                  }}
                  disabled={asking}
                  maxLength={MAX_QUESTION_LENGTH}
                />
                {questionError && <span className="field-error">{questionError}</span>}
              </div>

              {documents.length > 0 && !question && (
                <div className="starter-chips" aria-label="Sample questions">
                  {SAMPLE_QUESTIONS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      className="starter-chip"
                      onClick={() => {
                        setQuestion(sample);
                        setQuestionError('');
                      }}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      <span>{sample}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="composer-actions">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={asking || documents.length === 0}
                >
                  {asking ? (
                    <>
                      <Loader2 size={17} className="spin" aria-hidden="true" />
                      <span>Retrieving &amp; Generating…</span>
                    </>
                  ) : (
                    <>
                      <Send size={17} aria-hidden="true" />
                      <span>Ask DocPulse</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          <ResultDisplay result={latestResult} />
        </section>
      </div>
    </div>
  );
}
