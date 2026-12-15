import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function ProtectedRoute() {
  const { isAuthenticated, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return (
      <div className="fullscreen-loader" role="status" aria-live="polite">
        <Loader2 size={28} className="spin" aria-hidden="true" />
        <span>Verifying your DocPulse session...</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return <Outlet />;
}

export function PublicOnlyRoute() {
  const { isAuthenticated, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return (
      <div className="fullscreen-loader" role="status" aria-live="polite">
        <Loader2 size={28} className="spin" aria-hidden="true" />
        <span>Loading DocPulse...</span>
      </div>
    );
  }

  if (isAuthenticated) {
    const destination = location.state?.from?.pathname || '/workspace';
    return <Navigate to={destination} replace />;
  }

  return <Outlet />;
}
