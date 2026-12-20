import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  History,
  Loader2,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
} from 'lucide-react';
import DocumentInputPanel from '../components/DocumentInputPanel';
import ResultDisplay from '../components/ResultDisplay';
import { chatApi, documentsApi } from '../services/api';
import { groupSessionMessagesIntoTurns } from '../utils/chatTurns';
import { MAX_QUESTION_LENGTH, validateQuestionInput } from '../utils/validation';

const SAMPLE_QUESTIONS = [
  'Summarize the key points in my uploaded documents.',
  'What constraints, limits, or rules are stated in the document?',
  'Which exact sections support the main conclusion?',
];

/**
 * Core Document Q&A Studio (Days 24–25):
 * Two-column workbench with document upload/selection on the left,
 * live SSE answer streaming + stage loading indicators + error recovery on the right,
 * and seamless session resumption from the History page.
 */
export default function WorkspacePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSessionId = searchParams.get('session') || '';

  const [documents, setDocuments] = useState([]);
  const [totalLibraryCount, setTotalLibraryCount] = useState(0);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [docsError, setDocsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDocumentIds, setSelectedDocumentIds] = useState([]);

  const [question, setQuestion] = useState('');
  const [questionError, setQuestionError] = useState('');
  const [topK, setTopK] = useState(4);
  const [minSimilarity, setMinSimilarity] = useState(0.2);
  const [showSettings, setShowSettings] = useState(false);

  const [activeSessionId, setActiveSessionId] = useState(urlSessionId || null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sessionLoadError, setSessionLoadError] = useState('');

  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');
  const [loadingStage, setLoadingStage] = useState(null);
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [lastAttemptedQuestion, setLastAttemptedQuestion] = useState('');
  const [streamingResult, setStreamingResult] = useState(null);
  const [threadTurns, setThreadTurns] = useState([]);

  const streamAbortRef = useRef(null);
  const skipNextUrlLoadRef = useRef(null);

  const fetchDocuments = useCallback(async (search = '') => {
    setLoadingDocs(true);
    setDocsError('');
    try {
      const res = await documentsApi.list({ search, limit: 30 });
      const items = res?.data?.documents || [];
      setDocuments(items);
      if (!search.trim()) {
        const total = res?.data?.pagination?.totalDocuments;
        setTotalLibraryCount(typeof total === 'number' ? total : items.length);
      }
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

  useEffect(() => {
    return () => {
      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
      }
    };
  }, []);

  const loadExistingSession = useCallback(async (sessionId) => {
    if (!sessionId) return;
    setLoadingSession(true);
    setSessionLoadError('');
    try {
      const res = await chatApi.getSession(sessionId);
      const session = res?.data?.session;
      if (session) {
        setActiveSessionId(session.sessionId);
        const turns = groupSessionMessagesIntoTurns(session.messages, session.sessionId);
        setThreadTurns(turns.reverse());
        if (Array.isArray(session.documentIds) && session.documentIds.length > 0) {
          setSelectedDocumentIds(session.documentIds);
        }
      }
    } catch (err) {
      setSessionLoadError(err.message || 'Unable to load the selected chat session.');
    } finally {
      setLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    if (urlSessionId) {
      if (skipNextUrlLoadRef.current === urlSessionId) {
        skipNextUrlLoadRef.current = null;
        return;
      }
      loadExistingSession(urlSessionId);
    }
  }, [urlSessionId, loadExistingSession]);

  const handleToggleDocument = (documentId) => {
    setSelectedDocumentIds((prev) =>
      prev.includes(documentId)
        ? prev.filter((id) => id !== documentId)
        : [...prev, documentId]
    );
  };

  const handleDocumentUploaded = (doc) => {
    setDocuments((prev) => {
      const alreadyExists = prev.some((item) => item.documentId === doc.documentId);
      if (!alreadyExists) {
        setTotalLibraryCount((count) => count + 1);
      }
      return [doc, ...prev.filter((item) => item.documentId !== doc.documentId)];
    });
    setSelectedDocumentIds((prev) =>
      prev.includes(doc.documentId) ? prev : [doc.documentId, ...prev]
    );
    setAskError('');
  };

  const handleDocumentDeleted = (documentId) => {
    setDocuments((prev) => prev.filter((doc) => doc.documentId !== documentId));
    setTotalLibraryCount((count) => Math.max(0, count - 1));
    setSelectedDocumentIds((prev) => prev.filter((id) => id !== documentId));
  };

  const hasIndexedDocuments = totalLibraryCount > 0 || documents.length > 0;
  const effectiveDocCount = Math.max(totalLibraryCount, documents.length);

  const scopeSummary = useMemo(() => {
    if (!hasIndexedDocuments) {
      return 'No indexed documents yet — upload or paste a document first.';
    }
    if (selectedDocumentIds.length === 0) {
      return `Searching across all ${effectiveDocCount} indexed document${effectiveDocCount === 1 ? '' : 's'}.`;
    }
    return `Searching ${selectedDocumentIds.length} selected document${selectedDocumentIds.length === 1 ? '' : 's'}.`;
  }, [hasIndexedDocuments, effectiveDocCount, selectedDocumentIds.length]);

  const executeQuestion = async (rawQuestion) => {
    const validationErr = validateQuestionInput(rawQuestion);
    if (validationErr) {
      setQuestionError(validationErr);
      return;
    }

    if (!hasIndexedDocuments) {
      setAskError('Please upload or paste a document on the left before asking a question.');
      return;
    }

    if (streamAbortRef.current) {
      streamAbortRef.current.abort('superseded');
    }
    const controller = new AbortController();
    streamAbortRef.current = controller;

    const cleanQuestion = rawQuestion.trim();
    setAsking(true);
    setAskError('');
    setQuestionError('');
    setPendingQuestion(cleanQuestion);
    setLastAttemptedQuestion(cleanQuestion);
    setLoadingStage({
      stage: 'retrieving',
      message: 'Embedding question and searching your indexed document chunks…',
    });
    setStreamingResult({
      question: cleanQuestion,
      answer: '',
      retrieval: null,
    });

    try {
      const res = await chatApi.askStream(
        {
          question: cleanQuestion,
          documentIds: selectedDocumentIds.length > 0 ? selectedDocumentIds : undefined,
          sessionId: activeSessionId,
          topK,
          minSimilarity,
        },
        {
          signal: controller.signal,
          onStatus: (statusPayload) => {
            setLoadingStage(statusPayload);
          },
          onRetrieval: (retrievalPayload) => {
            setStreamingResult((prev) => ({
              ...(prev || { question: cleanQuestion, answer: '' }),
              retrieval: retrievalPayload?.retrieval || null,
            }));
          },
          onDelta: (deltaPayload) => {
            setStreamingResult((prev) => ({
              ...(prev || { question: cleanQuestion }),
              answer:
                typeof deltaPayload?.answerSoFar === 'string'
                  ? deltaPayload.answerSoFar
                  : `${prev?.answer || ''}${deltaPayload?.delta || ''}`,
            }));
          },
        }
      );

      const finalData = res?.data || null;
      if (finalData) {
        const finalizedTurn = {
          ...finalData,
          id: finalData.messageId || `turn-${Date.now()}`,
          createdAt: new Date().toISOString(),
        };
        setThreadTurns((prev) => [finalizedTurn, ...prev]);
        setQuestion('');
        if (finalData.sessionId) {
          skipNextUrlLoadRef.current = finalData.sessionId;
          setActiveSessionId(finalData.sessionId);
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.set('session', finalData.sessionId);
              return next;
            },
            { replace: true }
          );
        }
      }
    } catch (err) {
      if (controller.signal.reason === 'new_thread' || controller.signal.reason === 'superseded') {
        return;
      }
      if (err?.name === 'AbortError') {
        setAskError('Answer generation was cancelled.');
      } else {
        setAskError(err.message || 'Unable to generate an answer right now.');
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setAsking(false);
      setLoadingStage(null);
      setPendingQuestion('');
      setStreamingResult(null);
    }
  };

  const handleAskSubmit = async (e) => {
    e.preventDefault();
    await executeQuestion(question);
  };

  const handleQuestionKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !asking && hasIndexedDocuments) {
      e.preventDefault();
      executeQuestion(question);
    }
  };

  const handleStopGeneration = () => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort('user_stop');
    }
  };

  const handleStartNewThread = () => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort('new_thread');
    }
    skipNextUrlLoadRef.current = null;
    setActiveSessionId(null);
    setThreadTurns([]);
    setAskError('');
    setSessionLoadError('');
    setStreamingResult(null);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('session');
      return next;
    }, { replace: true });
  };

  return (
    <div className="workspace-container">
      <div className="workspace-grid">
        <DocumentInputPanel
          documents={documents}
          totalDocuments={totalLibraryCount}
          loadingDocs={loadingDocs}
          docsError={docsError}
          onRetryDocs={() => fetchDocuments(searchQuery)}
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
                <Link to="/history" className="btn btn-ghost btn-sm" title="Browse saved sessions">
                  <History size={15} aria-hidden="true" />
                  <span>History</span>
                </Link>
                {(activeSessionId || threadTurns.length > 0) && (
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

            {loadingSession && (
              <div className="stage-progress-bar" role="status" aria-live="polite">
                <Loader2 size={15} className="spin" aria-hidden="true" />
                <span>Loading saved conversation thread…</span>
              </div>
            )}

            {sessionLoadError && (
              <div className="alert alert-error" role="alert">
                <AlertCircle size={17} className="alert-icon" aria-hidden="true" />
                <div className="alert-body">
                  <span>{sessionLoadError}</span>
                  {urlSessionId && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => loadExistingSession(urlSessionId)}
                    >
                      Retry loading session
                    </button>
                  )}
                </div>
              </div>
            )}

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
                  onKeyDown={handleQuestionKeyDown}
                  disabled={asking}
                  maxLength={MAX_QUESTION_LENGTH}
                />
                {questionError && <span className="field-error">{questionError}</span>}
              </div>

              {hasIndexedDocuments && !question && !asking && (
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
                <span className="composer-shortcut-hint">Ctrl/⌘ + Enter to ask</span>
                <div className="composer-btn-group">
                  {asking && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleStopGeneration}
                    >
                      <Square size={15} aria-hidden="true" />
                      <span>Stop</span>
                    </button>
                  )}
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={asking || !hasIndexedDocuments}
                  >
                    {asking ? (
                      <>
                        <Loader2 size={17} className="spin" aria-hidden="true" />
                        <span>Streaming Answer…</span>
                      </>
                    ) : (
                      <>
                        <Send size={17} aria-hidden="true" />
                        <span>Ask DocPulse</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>

          {asking && (
            <ResultDisplay
              streaming
              loadingStage={loadingStage}
              pendingQuestion={pendingQuestion}
              result={streamingResult}
            />
          )}

          {!asking && askError && (
            <ResultDisplay
              error={askError}
              onRetry={() => executeQuestion(question || lastAttemptedQuestion)}
            />
          )}

          {!asking && !askError && threadTurns.length === 0 && <ResultDisplay result={null} />}

          {threadTurns.length > 0 && (
            <div className="turns-stack" aria-label="Session answers">
              {threadTurns.map((turn) => (
                <ResultDisplay key={turn.id} result={turn} hideEmptyState />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
