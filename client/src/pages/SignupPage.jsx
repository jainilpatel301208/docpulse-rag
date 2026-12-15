import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail, User } from 'lucide-react';
import AuthShell from '../components/AuthShell';
import { useAuth } from '../context/AuthContext';
import { validateSignupForm } from '../utils/validation';

export default function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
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
    const errors = validateSignupForm(form);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setApiError('');
    try {
      await signup({
        username: form.username.trim(),
        email: form.email.trim(),
        password: form.password,
      });
      navigate('/workspace', { replace: true });
    } catch (err) {
      setApiError(err.message || 'Unable to create your account. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Create your DocPulse account"
      subtitle="Upload PDFs or notes and get cited, hallucination-checked answers."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="auth-link">
            Log in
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
          <label htmlFor="signup-username" className="field-label">
            Username
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <User size={17} />
            </span>
            <input
              id="signup-username"
              name="username"
              type="text"
              autoComplete="username"
              placeholder="jainil_dev"
              value={form.username}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.username)}
              aria-describedby={
                fieldErrors.username ? 'signup-username-error' : 'signup-username-hint'
              }
              className={`input has-left-icon${fieldErrors.username ? ' input-error' : ''}`}
            />
          </div>
          {fieldErrors.username ? (
            <span id="signup-username-error" className="field-error">
              {fieldErrors.username}
            </span>
          ) : (
            <span id="signup-username-hint" className="field-hint">
              3–30 characters: letters, numbers, and underscores only.
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="signup-email" className="field-label">
            Email Address
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Mail size={17} />
            </span>
            <input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="researcher@docpulse.dev"
              value={form.email}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'signup-email-error' : undefined}
              className={`input has-left-icon${fieldErrors.email ? ' input-error' : ''}`}
            />
          </div>
          {fieldErrors.email && (
            <span id="signup-email-error" className="field-error">
              {fieldErrors.email}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="signup-password" className="field-label">
            Password
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Lock size={17} />
            </span>
            <input
              id="signup-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Minimum 6 characters"
              value={form.password}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'signup-password-error' : undefined}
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
            <span id="signup-password-error" className="field-error">
              {fieldErrors.password}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="signup-confirm-password" className="field-label">
            Confirm Password
          </label>
          <div className="input-wrap">
            <span className="input-icon" aria-hidden="true">
              <Lock size={17} />
            </span>
            <input
              id="signup-confirm-password"
              name="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Re-enter your password"
              value={form.confirmPassword}
              onChange={handleChange}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.confirmPassword)}
              aria-describedby={
                fieldErrors.confirmPassword ? 'signup-confirm-error' : undefined
              }
              className={`input has-left-icon${
                fieldErrors.confirmPassword ? ' input-error' : ''
              }`}
            />
          </div>
          {fieldErrors.confirmPassword && (
            <span id="signup-confirm-error" className="field-error">
              {fieldErrors.confirmPassword}
            </span>
          )}
        </div>

        <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
          {submitting ? (
            <>
              <Loader2 size={18} className="spin" aria-hidden="true" />
              <span>Creating account...</span>
            </>
          ) : (
            <span>Create Account</span>
          )}
        </button>
      </form>
    </AuthShell>
  );
}
