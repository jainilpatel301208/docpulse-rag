import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  History,
  Loader2,
  MessageSquare,
  RotateCw,
  Search,
  Shield,
  Trash2,
  Zap,
} from 'lucide-react';
import ResultDisplay from '../components/ResultDisplay';
import { chatApi, usageApi } from '../services/api';
import { formatTimestamp, groupSessionMessagesIntoTurns } from '../utils/chatTurns';

const HISTORY_PAGE_LIMIT = 10;

/**
 * Day 25 Core Screen:
 * Saved Q&A History view with session search, pagination, loading indicators,
 * error recovery, full citation-backed turn playback, and resume-in-studio action.
 */
export default function HistoryPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSessionId = searchParams.get('session') || '';
  const requestedSessionIdRef = useRef(requestedSessionId);
  requestedSessionIdRef.current = requestedSessionId;

  const [sessions, setSessions] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: HISTORY_PAGE_LIMIT,
    totalSessions: 0,
    totalPages: 1,
    hasMore: false,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState('');
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  const [selectedSessionId, setSelectedSessionId] = useState(requestedSessionId);
  const [activeSession, setActiveSession] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [usageSummary, setUsageSummary] = useState(null);
  const [loadingUsage, setLoadingUsage] = useState(true);
  const [usageError, setUsageError] = useState('');
  const [clearingCache, setClearingCache] = useState(false);
  const [showUsageLogs, setShowUsageLogs] = useState(false);

  const fetchUsageSummary = useCallback(async () => {
    setLoadingUsage(true);
    setUsageError('');
    try {
      const res = await usageApi.getSummary({ limit: 8 });
      setUsageSummary(res?.data || null);
    } catch (err) {
      setUsageError(err.message || 'Unable to load API usage summary.');
    } finally {
      setLoadingUsage(false);
    }
  }, []);

  useEffect(() => {
    fetchUsageSummary();
  }, [fetchUsageSummary]);

  const handleClearCache = async () => {
    setClearingCache(true);
    try {
      await usageApi.clearCache();
      await fetchUsageSummary();
    } catch (err) {
      setUsageError(err.message || 'Unable to clear response cache.');
    } finally {
      setClearingCache(false);
    }
  };

  const fetchSessions = useCallback(async ({ search = '', targetPage = 1 } = {}) => {
    setLoadingList(true);
    setListError('');
    try {
      const res = await chatApi.listHistory({
        search,
        page: targetPage,
        limit: HISTORY_PAGE_LIMIT,
      });
      const data = res?.data || {};
      const items = Array.isArray(data.sessions) ? data.sessions : [];
      setSessions(items);
      if (data.pagination) {
        setPagination(data.pagination);
      }

      setSelectedSessionId((currentId) => {
        const requested = requestedSessionIdRef.current;
        if (requested && items.some((s) => s.sessionId === requested)) {
          return requested;
        }
        if (currentId && items.some((s) => s.sessionId === currentId)) {
          return currentId;
        }
        return items[0]?.sessionId || '';
      });
    } catch (err) {
      setListError(err.message || 'Unable to load your conversation history.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchSessions({ search: searchQuery, targetPage: page });
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, page, fetchSessions]);

  const fetchSessionDetail = useCallback(async (sessionId) => {
    if (!sessionId) {
      setActiveSession(null);
      setDetailError('');
      return;
    }

    setLoadingDetail(true);
    setDetailError('');
    try {
      const res = await chatApi.getSession(sessionId);
      setActiveSession(res?.data?.session || null);
    } catch (err) {
      setActiveSession(null);
      setDetailError(err.message || 'Unable to load the selected conversation thread.');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    fetchSessionDetail(selectedSessionId);
  }, [selectedSessionId, fetchSessionDetail]);

  const handleSelectSession = (sessionId) => {
    setSelectedSessionId(sessionId);
    setDeleteError('');
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('session', sessionId);
      return next;
    }, { replace: true });
  };

  const handleDeleteSession = async (sessionId, e) => {
    if (e) e.stopPropagation();
    setDeletingId(sessionId);
    setDeleteError('');
    try {
      await chatApi.deleteSession(sessionId);
      const remaining = sessions.filter((item) => item.sessionId !== sessionId);
      setSessions(remaining);
      setPagination((prev) => ({
        ...prev,
        totalSessions: Math.max(0, (prev.totalSessions || 1) - 1),
      }));

      if (selectedSessionId === sessionId) {
        const nextId = remaining[0]?.sessionId || '';
        setSelectedSessionId(nextId);
        if (!nextId) {
          setActiveSession(null);
        }
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          if (nextId) next.set('session', nextId);
          else next.delete('session');
          return next;
        }, { replace: true });
      }
      if (remaining.length === 0 && page > 1) {
        setPage((p) => Math.max(1, p - 1));
      }
    } catch (err) {
      setDeleteError(err.message || 'Could not delete this conversation session.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleContinueInStudio = () => {
    if (!activeSession?.sessionId) return;
    navigate(`/workspace?session=${encodeURIComponent(activeSession.sessionId)}`);
  };

  const turns = useMemo(() => {
    if (!activeSession) return [];
    return groupSessionMessagesIntoTurns(activeSession.messages, activeSession.sessionId);
  }, [activeSession]);

  return (
    <div className="workspace-container">
      <section className="panel usage-overview-panel" aria-label="API usage and cost controls">
        <div className="panel-header">
          <div>
            <h2 className="panel-title usage-panel-title">
              <Activity size={17} aria-hidden="true" />
              <span>Usage, Caching &amp; Cost Controls</span>
            </h2>
            <p className="panel-subtitle">
              Per-user token logging, repeated-query cache savings, and active rate/input caps.
            </p>
          </div>
          <div className="header-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowUsageLogs((prev) => !prev)}
              aria-expanded={showUsageLogs}
            >
              <span>{showUsageLogs ? 'Hide Recent Logs' : 'Recent Logs'}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleClearCache}
              disabled={clearingCache || loadingUsage}
              title="Clear your cached Q&A responses"
            >
              {clearingCache ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Zap size={14} aria-hidden="true" />
              )}
              <span>Clear Cache</span>
            </button>
          </div>
        </div>

        {usageError ? (
          <div className="alert alert-error" role="alert">
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <span>{usageError}</span>
          </div>
        ) : loadingUsage && !usageSummary ? (
          <div className="stage-progress-bar" role="status">
            <Loader2 size={15} className="spin" aria-hidden="true" />
            <span>Loading API usage metrics…</span>
          </div>
        ) : usageSummary ? (
          <>
            <div className="usage-stats-grid">
              <div className="usage-stat-card">
                <span className="usage-stat-label">Requests (24h)</span>
                <strong className="usage-stat-value mono">
                  {usageSummary.daily?.requests24h ?? 0}
                </strong>
                <span className="usage-stat-sub">
                  {usageSummary.totals?.totalRequests ?? 0} total logged
                </span>
              </div>
              <div className="usage-stat-card">
                <span className="usage-stat-label">Tokens Used (24h)</span>
                <strong className="usage-stat-value mono">
                  {(usageSummary.daily?.tokensUsed24h ?? 0).toLocaleString()}
                </strong>
                <span className="usage-stat-sub">
                  {usageSummary.daily?.tokenLimit24h > 0
                    ? `of ${usageSummary.daily.tokenLimit24h.toLocaleString()} daily cap`
                    : 'No daily cap'}
                </span>
              </div>
              <div className="usage-stat-card">
                <span className="usage-stat-label">Cache Hit Rate</span>
                <strong className="usage-stat-value mono">
                  {Math.round((usageSummary.totals?.cacheHitRate ?? 0) * 100)}%
                </strong>
                <span className="usage-stat-sub">
                  {(usageSummary.totals?.savedTokens ?? 0).toLocaleString()} tokens saved
                </span>
              </div>
              <div className="usage-stat-card">
                <span className="usage-stat-label">Rate &amp; Token Limits</span>
                <strong className="usage-stat-value mono">
                  {usageSummary.rateLimit?.maxRequests ?? 30} req/min
                </strong>
                <span className="usage-stat-sub">
                  <Shield size={11} aria-hidden="true" /> Max{' '}
                  {usageSummary.limits?.maxCompletionTokens ?? 600} out tokens ·{' '}
                  {(usageSummary.limits?.maxContextChars ?? 12000).toLocaleString()} ctx chars
                </span>
              </div>
            </div>

            {showUsageLogs && (
              <div className="usage-logs-wrap">
                {!usageSummary.recentLogs || usageSummary.recentLogs.length === 0 ? (
                  <p className="field-hint">
                    No API usage logged yet. Upload a document or ask a question to record usage.
                  </p>
                ) : (
                  <div className="usage-table-scroll">
                    <table className="usage-table">
                      <thead>
                        <tr>
                          <th>Endpoint</th>
                          <th>Mode</th>
                          <th>Billed Tokens</th>
                          <th>Saved</th>
                          <th>Latency</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usageSummary.recentLogs.map((log) => (
                          <tr key={log.logId}>
                            <td className="mono">{log.endpoint}</td>
                            <td>
                              <span
                                className={`badge ${log.cached ? 'badge-info' : 'badge-neutral'}`}
                              >
                                {log.cached ? 'Cache Hit' : 'Live API'}
                              </span>
                            </td>
                            <td className="mono">{log.totalTokens}</td>
                            <td className="mono">{log.savedTokens}</td>
                            <td className="mono">{log.latencyMs} ms</td>
                            <td>{formatTimestamp(log.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        ) : null}
      </section>

      <div className="history-grid">
        <aside className="panel" aria-label="Saved Q&A sessions">
          <div className="panel-header">
            <div>
              <h1 className="panel-title">Q&amp;A History</h1>
              <p className="panel-subtitle">
                {pagination.totalSessions} saved conversation
                {pagination.totalSessions === 1 ? '' : 's'}
              </p>
            </div>
            <Link to="/workspace" className="btn btn-secondary btn-sm">
              <span>New Q&amp;A</span>
            </Link>
          </div>

          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Search size={15} />
            </span>
            <input
              type="search"
              className="input input-sm has-left-icon"
              placeholder="Search questions or answers…"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              aria-label="Search conversation history"
            />
          </div>

          {deleteError && (
            <div className="alert alert-error" role="alert">
              <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
              <span>{deleteError}</span>
            </div>
          )}

          {listError ? (
            <div className="alert-stack" role="alert">
              <div className="alert alert-error">
                <AlertCircle size={17} className="alert-icon" aria-hidden="true" />
                <span>{listError}</span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => fetchSessions({ search: searchQuery, targetPage: page })}
              >
                <RotateCw size={15} aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          ) : loadingList ? (
            <div className="history-loading-state" role="status" aria-live="polite">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <span>Loading your conversation history…</span>
            </div>
          ) : sessions.length === 0 ? (
            <div className="empty-inline history-empty-box">
              <History size={18} aria-hidden="true" />
              <div>
                <p>
                  {searchQuery
                    ? 'No conversations match your search.'
                    : 'No saved Q&A sessions yet. Ask a question in Q&A Studio to start building history.'}
                </p>
                {searchQuery ? (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      setSearchQuery('');
                      setPage(1);
                    }}
                  >
                    Clear search filter
                  </button>
                ) : (
                  <Link to="/workspace" className="btn-link">
                    Go to Q&amp;A Studio
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <>
              <ul className="session-list" aria-label="Conversation sessions">
                {sessions.map((session) => {
                  const isSelected = session.sessionId === selectedSessionId;
                  return (
                    <li
                      key={session.sessionId}
                      className={`session-card${isSelected ? ' session-card--selected' : ''}`}
                    >
                      <button
                        type="button"
                        className="session-card-btn"
                        onClick={() => handleSelectSession(session.sessionId)}
                        aria-current={isSelected ? 'true' : undefined}
                      >
                        <div className="session-card-top">
                          <span className="session-card-title">{session.title}</span>
                        </div>
                        {session.lastAnswerPreview && (
                          <p className="session-card-preview">{session.lastAnswerPreview}</p>
                        )}
                        <div className="session-card-meta">
                          <span>
                            {session.turnCount || 1} turn{session.turnCount === 1 ? '' : 's'}
                          </span>
                          <span>·</span>
                          <span>{formatTimestamp(session.lastMessageAt)}</span>
                          {session.lastGrounded === false && (
                            <>
                              <span>·</span>
                              <span className="session-flag-ungrounded">No source match</span>
                            </>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        className="btn-icon-danger"
                        onClick={(e) => handleDeleteSession(session.sessionId, e)}
                        disabled={deletingId === session.sessionId}
                        aria-label={`Delete conversation ${session.title}`}
                        title="Delete conversation"
                      >
                        {deletingId === session.sessionId ? (
                          <Loader2 size={15} className="spin" aria-hidden="true" />
                        ) : (
                          <Trash2 size={15} aria-hidden="true" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>

              {pagination.totalPages > 1 && (
                <div className="pagination-bar" aria-label="History pagination">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={page <= 1 || loadingList}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                    <span>Previous</span>
                  </button>
                  <span className="pagination-label mono">
                    Page {pagination.page} / {pagination.totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!pagination.hasMore || loadingList}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    <span>Next</span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
            </>
          )}
        </aside>

        <section className="workspace-main" aria-label="Conversation thread details">
          {loadingDetail ? (
            <div className="panel history-detail-loading" role="status" aria-live="polite">
              <Loader2 size={24} className="spin" aria-hidden="true" />
              <p>Loading conversation turns and citations…</p>
              <div className="answer-skeleton" aria-hidden="true">
                <div className="skeleton-line skeleton-line--lg" />
                <div className="skeleton-line skeleton-line--md" />
                <div className="skeleton-line skeleton-line--sm" />
              </div>
            </div>
          ) : detailError ? (
            <div className="panel" role="alert">
              <div className="alert alert-error">
                <AlertCircle size={18} className="alert-icon" aria-hidden="true" />
                <div className="alert-body">
                  <strong>Failed to load conversation</strong>
                  <p>{detailError}</p>
                </div>
              </div>
              {selectedSessionId && (
                <div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => fetchSessionDetail(selectedSessionId)}
                  >
                    <RotateCw size={15} aria-hidden="true" />
                    <span>Retry Loading Thread</span>
                  </button>
                </div>
              )}
            </div>
          ) : !activeSession ? (
            <div className="result-empty">
              <div className="result-empty-icon" aria-hidden="true">
                <MessageSquare size={26} />
              </div>
              <h3>Select a saved Q&amp;A session</h3>
              <p>
                Pick any conversation from the left to inspect every question, grounded answer,
                source page citation, and token metric — or resume it in Q&amp;A Studio.
              </p>
            </div>
          ) : (
            <>
              <div className="panel history-thread-header">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title">{activeSession.title}</h2>
                    <p className="panel-subtitle history-thread-meta">
                      <span>
                        <Clock size={13} aria-hidden="true" /> Updated{' '}
                        {formatTimestamp(activeSession.lastMessageAt)}
                      </span>
                      <span>·</span>
                      <span>
                        {turns.length} turn{turns.length === 1 ? '' : 's'}
                      </span>
                      {activeSession.documentIds?.length > 0 && (
                        <>
                          <span>·</span>
                          <span>
                            {activeSession.documentIds.length} scoped document
                            {activeSession.documentIds.length === 1 ? '' : 's'}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleContinueInStudio}
                  >
                    <span>Continue in Studio</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="turns-stack">
                {turns.map((turn) => (
                  <ResultDisplay key={turn.id} result={turn} hideEmptyState />
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
