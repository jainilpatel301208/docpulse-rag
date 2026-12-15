const TOKEN_KEY = 'docpulse_token';

function getApiBaseUrl() {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_API_URL
      : '';
  return (envUrl || '').replace(/\/$/, '');
}

export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = data?.code || null;
    this.data = data;
  }
}

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function isRemoteBrowserWithLocalApi(baseUrl) {
  if (typeof window === 'undefined' || !window.location?.hostname) return false;
  const pageHost = window.location.hostname;
  const isLocalPage = pageHost === 'localhost' || pageHost === '127.0.0.1';
  if (isLocalPage) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl);
}

function buildQueryString(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    query.set(key, String(value));
  });
  const serialized = query.toString();
  return serialized ? `?${serialized}` : '';
}

/**
 * Perform an HTTP request against the DocPulse backend API.
 * Supports JSON payloads and multipart FormData uploads, attaching Bearer JWT automatically.
 */
export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, token = getStoredToken(), headers = {} } = options;
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}${path}`;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  const requestHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  if (body !== undefined && !isFormData) {
    requestHeaders['Content-Type'] = 'application/json';
  }

  if (token) {
    requestHeaders.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: body !== undefined ? (isFormData ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    const message = isRemoteBrowserWithLocalApi(baseUrl)
      ? 'DocPulse is pointing to localhost instead of the live backend. Set VITE_API_URL and redeploy.'
      : 'Unable to reach the DocPulse server. Please verify the backend is running on port 5002.';
    throw new ApiError(message, 0);
  }

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  } else if (response.ok && contentType.includes('text/html')) {
    throw new ApiError(
      'Received HTML instead of JSON from the API. Check VITE_API_URL or Vite proxy settings.',
      response.status || 502
    );
  }

  if (!response.ok) {
    const message =
      (data && data.message) || `Request failed with status ${response.status}.`;
    throw new ApiError(message, response.status, data);
  }

  return data;
}

export const authApi = {
  signup: ({ username, email, password }) =>
    apiRequest('/api/auth/signup', {
      method: 'POST',
      body: { username, email, password },
      token: null,
    }),

  login: ({ identifier, password }) =>
    apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email: identifier, password },
      token: null,
    }),

  getMe: (token) =>
    apiRequest('/api/auth/me', {
      method: 'GET',
      token,
    }),
};

export const healthApi = {
  check: () =>
    apiRequest('/health', {
      method: 'GET',
      token: null,
    }),
};

export const documentsApi = {
  list: ({ search, page, limit } = {}) => {
    const trimmedSearch = typeof search === 'string' ? search.trim() : '';
    const qs = buildQueryString({
      search: trimmedSearch || undefined,
      page,
      limit,
    });
    return apiRequest(`/api/documents${qs}`, { method: 'GET' });
  },

  getById: (documentId) =>
    apiRequest(`/api/documents/${encodeURIComponent(documentId)}`, { method: 'GET' }),

  uploadFile: ({ file, title, chunkSize, chunkOverlap }) => {
    const formData = new FormData();
    formData.append('file', file);
    if (title && title.trim()) {
      formData.append('title', title.trim());
    }
    if (chunkSize !== undefined) {
      formData.append('chunkSize', String(chunkSize));
    }
    if (chunkOverlap !== undefined) {
      formData.append('chunkOverlap', String(chunkOverlap));
    }
    return apiRequest('/api/documents/upload', {
      method: 'POST',
      body: formData,
    });
  },

  uploadText: ({ title, text, chunkSize, chunkOverlap }) =>
    apiRequest('/api/documents/upload', {
      method: 'POST',
      body: {
        ...(title && title.trim() ? { title: title.trim() } : {}),
        text,
        ...(chunkSize !== undefined ? { chunkSize } : {}),
        ...(chunkOverlap !== undefined ? { chunkOverlap } : {}),
      },
    }),

  remove: (documentId) =>
    apiRequest(`/api/documents/${encodeURIComponent(documentId)}`, {
      method: 'DELETE',
    }),
};

export const chatApi = {
  ask: ({
    question,
    documentIds,
    text,
    title,
    sessionId,
    topK = 4,
    minSimilarity = 0.2,
  }) => {
    const payload = {
      question: question.trim(),
      topK,
      minSimilarity,
    };

    if (sessionId) {
      payload.sessionId = sessionId;
    }

    if (Array.isArray(documentIds) && documentIds.length > 0) {
      payload.documentIds = documentIds;
    } else if (typeof text === 'string' && text.trim()) {
      payload.text = text;
      if (title && title.trim()) {
        payload.title = title.trim();
      }
    }

    return apiRequest('/api/chat/ask', {
      method: 'POST',
      body: payload,
    });
  },

  listHistory: ({ search, page, limit } = {}) => {
    const trimmedSearch = typeof search === 'string' ? search.trim() : '';
    const qs = buildQueryString({
      search: trimmedSearch || undefined,
      page,
      limit,
    });
    return apiRequest(`/api/chat/history${qs}`, { method: 'GET' });
  },

  getSession: (sessionId) =>
    apiRequest(`/api/chat/history/${encodeURIComponent(sessionId)}`, { method: 'GET' }),

  deleteSession: (sessionId) =>
    apiRequest(`/api/chat/history/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
};
