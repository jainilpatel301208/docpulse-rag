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

function isLocalPageHost() {
  if (typeof window === 'undefined' || !window.location?.hostname) return true;
  const pageHost = window.location.hostname;
  return pageHost === 'localhost' || pageHost === '127.0.0.1';
}

function isRemoteBrowserWithLocalApi(baseUrl) {
  if (isLocalPageHost()) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl);
}

export function formatNetworkError(baseUrl = '') {
  if (isRemoteBrowserWithLocalApi(baseUrl)) {
    return 'DocPulse is pointing to localhost instead of the live backend. Set VITE_API_URL and redeploy.';
  }
  const hasRemoteTarget =
    (baseUrl && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl)) ||
    !isLocalPageHost();
  if (hasRemoteTarget) {
    return 'Unable to reach the DocPulse server. Please check your connection or wait a moment if the backend is waking up.';
  }
  return 'Unable to reach the DocPulse server. Please verify the backend is running on port 5002.';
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
    throw new ApiError(formatNetworkError(baseUrl), 0);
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

function buildChatAskPayload({
  question,
  documentIds,
  text,
  title,
  sessionId,
  topK = 4,
  minSimilarity = 0.2,
}) {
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

  return payload;
}

function parseSseEventBlock(block) {
  const lines = block.split(/\r?\n/);
  let eventName = 'message';
  const dataLines = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim() || 'message';
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');
  let parsedData = rawData;
  try {
    parsedData = JSON.parse(rawData);
  } catch {
    // Keep raw string if not JSON
  }

  return { event: eventName, data: parsedData };
}

export const chatApi = {
  ask: (params) =>
    apiRequest('/api/chat/ask', {
      method: 'POST',
      body: buildChatAskPayload(params),
    }),

  askStream: async (params, { signal, onStatus, onRetrieval, onDelta, onDone } = {}) => {
    const baseUrl = getApiBaseUrl();
    const url = `${baseUrl}/api/chat/ask/stream`;
    const token = getStoredToken();
    const headers = {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildChatAskPayload(params)),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw err;
      }
      throw new ApiError(formatNetworkError(baseUrl), 0);
    }

    if (!response.ok) {
      let data = null;
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          data = await response.json();
        } catch {
          data = null;
        }
      }
      const message =
        (data && data.message) || `Request failed with status ${response.status}.`;
      throw new ApiError(message, response.status, data);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      throw new ApiError(
        'Received HTML instead of an SSE stream from the API. Check VITE_API_URL or Vite proxy settings.',
        response.status || 502
      );
    }

    if (!response.body || typeof response.body.getReader !== 'function') {
      return chatApi.ask(params);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalPayload = null;

    const handleParsedEvent = (parsed) => {
      if (!parsed) return;
      if (parsed.event === 'status' && typeof onStatus === 'function') {
        onStatus(parsed.data);
      } else if (parsed.event === 'retrieval' && typeof onRetrieval === 'function') {
        onRetrieval(parsed.data);
      } else if (parsed.event === 'delta' && typeof onDelta === 'function') {
        onDelta(parsed.data);
      } else if (parsed.event === 'done') {
        finalPayload = parsed.data;
        if (typeof onDone === 'function') {
          onDone(parsed.data);
        }
      } else if (parsed.event === 'error') {
        const errData = parsed.data || {};
        throw new ApiError(
          errData.message || 'Streaming request failed.',
          errData.statusCode || 500,
          errData
        );
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';
      for (const part of parts) {
        handleParsedEvent(parseSseEventBlock(part));
      }
    }

    const tail = buffer + decoder.decode();
    if (tail.trim()) {
      for (const part of tail.split(/\r?\n\r?\n/)) {
        handleParsedEvent(parseSseEventBlock(part));
      }
    }

    if (!finalPayload) {
      throw new ApiError('Response stream ended before the answer completed.', 502);
    }

    return finalPayload;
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

export const usageApi = {
  getSummary: ({ limit } = {}) => {
    const qs = buildQueryString({ limit });
    return apiRequest(`/api/usage${qs}`, { method: 'GET' });
  },

  clearCache: () =>
    apiRequest('/api/usage/cache', { method: 'DELETE' }),
};
