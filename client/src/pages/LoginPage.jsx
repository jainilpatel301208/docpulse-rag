import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail } from 'lucide-react';
import AuthShell from '../components/AuthShell';
import { useAuth } from '../context/AuthContext';
import { validateLoginForm } from '../utils/validation';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [form, setForm] = useState({ identifier: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [apiError, setApiError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: '' }));
    }
    if (apiError) setApiError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const errors = validateLoginForm(form);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setApiError('');
    try {
      await login({
        identifier: form.identifier.trim(),
        password: form.password,
      });
      const destination = location.state?.from?.pathname || '/workspace';
      navigate(destination, { replace: true });
    } catch (err) {
      setApiError(err.message || 'Unable to log in. Please check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in with your email or username to query your private document library."
      footer={
        <>
          New to DocPulse?{' '}
          <Link to="/signup" className="auth-link">
            Create an account
          </Link>
        </>
      }
    >
      <form className="form-stack" onSubmit={handleSubmit} noValidate>
        {apiError && (
          <div className="alert alert-error" role="alert">
            <AlertCircle size={18} className="alert-icon" aria-hidden="true" />
            <span>{apiError}</span>
          </div>
        )}

        <div className="field">
          <label htmlFor="login-identifier" className="field-label">
            Email or Username
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Mail size={17} />
            </span>
            <input
              id="login-identifier"
              name="identifier"
              type="text"
              autoComplete="username"
              placeholder="researcher@docpulse.dev or jainil_dev"
              value={form.identifier}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.identifier)}
              aria-describedby={fieldErrors.identifier ? 'login-identifier-error' : undefined}
              className={`input has-left-icon${fieldErrors.identifier ? ' input-error' : ''}`}
            />
          </div>
          {fieldErrors.identifier && (
            <span id="login-identifier-error" className="field-error">
              {fieldErrors.identifier}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="login-password" className="field-label">
            Password
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Lock size={17} />
            </span>
            <input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="Enter your password"
              value={form.password}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
              className={`input has-left-icon has-right-action${
                fieldErrors.password ? ' input-error' : ''
              }`}
            />
            <button
              type="button"
              className="input-action-btn"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
            >
              {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
          {fieldErrors.password && (
            <span id="login-password-error" className="field-error">
              {fieldErrors.password}
            </span>
          )}
        </div>

        <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
          {submitting ? (
            <>
              <Loader2 size={18} className="spin" aria-hidden="true" />
              <span>Signing in...</span>
            </>
          ) : (
            <span>Open Q&amp;A Workspace</span>
          )}
        </button>
      </form>
    </AuthShell>
  );
}
