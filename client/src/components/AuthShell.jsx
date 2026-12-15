import { NavLink } from 'react-router-dom';
import { FileText } from 'lucide-react';

/**
 * Shared authentication shell adapted from Track A with DocPulse branding and Login/Sign Up tabs.
 */
export default function AuthShell({ title, subtitle, footer, children }) {
  return (
    <main className="auth-page">
      <div className="auth-container">
        <header className="auth-brand">
          <div className="brand-mark">
            <span className="brand-badge" aria-hidden="true">
              <FileText size={20} strokeWidth={2.2} />
            </span>
            <span>DOCPULSE</span>
          </div>
          <p className="auth-tagline">
            Grounded Document Q&amp;A with page &amp; chunk citations.
          </p>
        </header>

        <section className="auth-card" aria-labelledby="auth-heading">
          <nav className="auth-tabs" aria-label="Authentication mode">
            <NavLink
              to="/login"
              className={({ isActive }) => `auth-tab${isActive ? ' active' : ''}`}
            >
              Login
            </NavLink>
            <NavLink
              to="/signup"
              className={({ isActive }) => `auth-tab${isActive ? ' active' : ''}`}
            >
              Sign Up
            </NavLink>
          </nav>

          <div>
            <h1 id="auth-heading" className="auth-heading">
              {title}
            </h1>
            {subtitle && <p className="field-hint auth-subtitle">{subtitle}</p>}
          </div>

          {children}

          {footer && <div className="auth-footer">{footer}</div>}
        </section>
      </div>
    </main>
  );
}
