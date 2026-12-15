import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { authApi, getStoredToken, setStoredToken } from '../services/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getStoredToken());
  const [user, setUser] = useState(null);
  const [initializing, setInitializing] = useState(() => Boolean(getStoredToken()));

  const clearSession = useCallback(() => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
  }, []);

  const refreshUser = useCallback(
    async (activeToken = token) => {
      if (!activeToken) {
        setUser(null);
        setInitializing(false);
        return null;
      }

      try {
        const res = await authApi.getMe(activeToken);
        setUser(res.user);
        return res.user;
      } catch (err) {
        if (err.status === 401) {
          clearSession();
        }
        return null;
      } finally {
        setInitializing(false);
      }
    },
    [token, clearSession]
  );

  useEffect(() => {
    const initialToken = getStoredToken();
    if (initialToken) {
      refreshUser(initialToken);
    } else {
      setInitializing(false);
    }
    // Hydrate existing JWT session once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyAuthResponse = useCallback((res) => {
    setStoredToken(res.token);
    setToken(res.token);
    setUser(res.user);
    return res;
  }, []);

  const signup = useCallback(
    async (payload) => {
      const res = await authApi.signup(payload);
      return applyAuthResponse(res);
    },
    [applyAuthResponse]
  );

  const login = useCallback(
    async (credentials) => {
      const res = await authApi.login(credentials);
      return applyAuthResponse(res);
    },
    [applyAuthResponse]
  );

  const logout = useCallback(() => {
    clearSession();
  }, [clearSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        initializing,
        isAuthenticated: Boolean(token && user),
        signup,
        login,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
