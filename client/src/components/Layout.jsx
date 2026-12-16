import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { FileText, History, LogOut, SearchCheck, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { healthApi } from '../services/api';

/**
 * Shared authenticated shell for DocPulse featuring brand header,
 * live backend readiness indicator, user badge, and logout action.
 */
export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [serverHealth, setServerHealth] = useState({ status: 'checking', llmConfigured: null });

  useEffect(() => {
    let active = true;
    healthApi
      .check()
      .then((res) => {
        if (!active) return;
        setServerHealth({
          status: res?.status === 'ok' ? 'ready' : 'degraded',
          llmConfigured: Boolean(res?.llm?.configured),
        });
      })
      .catch(() => {
        if (!active) return;
        setServerHealth({ status: 'offline', llmConfigured: null });
      });

    return () => {
      active = false;
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <NavLink to="/workspace" className="topbar-brand">
            <span className="topbar-brand-icon" aria-hidden="true">
              <FileText size={18} strokeWidth={2.2} />
            </span>
            <span className="topbar-brand-text">
              <span className="topbar-brand-name">DocPulse</span>
              <span className="topbar-brand-sub">RAG Workspace</span>
            </span>
          </NavLink>

          <nav className="topbar-nav" aria-label="Primary navigation">
            <NavLink
              to="/workspace"
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <SearchCheck size={16} aria-hidden="true" />
              <span>Q&amp;A Studio</span>
            </NavLink>
            <NavLink
              to="/history"
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <History size={16} aria-hidden="true" />
              <span>History</span>
            </NavLink>
          </nav>
        </div>

        <div className="topbar-right">
          <span
            className={`status-pill status-pill--${serverHealth.status}`}
            title={
              serverHealth.status === 'ready'
                ? serverHealth.llmConfigured
                  ? 'API and LLM key configured'
                  : 'API connected (set LLM_API_KEY in server/.env for live AI answers)'
                : 'Backend status'
            }
          >
            <span className="status-dot" aria-hidden="true" />
            <span>
              {serverHealth.status === 'checking'
                ? 'Checking API…'
                : serverHealth.status === 'offline'
                  ? 'API Offline'
                  : serverHealth.llmConfigured
                    ? 'API + LLM Ready'
                    : 'API Ready'}
            </span>
          </span>

          <div className="user-chip" aria-label={`Signed in as ${user?.username}`}>
            <User size={15} aria-hidden="true" />
            <span className="user-name">@{user?.username}</span>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleLogout}
            aria-label="Log out"
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Log out</span>
          </button>
        </div>
      </header>

      <main className="main-content">
        <Outlet />
      </main>
    </div>
  );
}
