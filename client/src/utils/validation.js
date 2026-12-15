const USERNAME_REGEX = /^[a-zA-Z0-9_]+$/;
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB matching server uploadMiddleware
export const SUPPORTED_FILE_EXTENSIONS = ['.pdf', '.txt', '.md'];
export const MIN_QUESTION_LENGTH = 3;
export const MAX_QUESTION_LENGTH = 500;

/**
 * Validate login form inputs (reused from Track A auth pattern).
 * @param {{ identifier: string, password: string }} values
 * @returns {{ identifier?: string, password?: string }}
 */
export function validateLoginForm(values) {
  const errors = {};
  const identifier = (values.identifier || '').trim();
  const password = values.password || '';

  if (!identifier) {
    errors.identifier = 'Please enter your email or username.';
  }

  if (!password) {
    errors.password = 'Please enter your password.';
  }

  return errors;
}

/**
 * Validate signup form inputs matching backend User model & authController rules.
 * @param {{ username: string, email: string, password: string, confirmPassword: string }} values
 * @returns {{ username?: string, email?: string, password?: string, confirmPassword?: string }}
 */
export function validateSignupForm(values) {
  const errors = {};
  const username = (values.username || '').trim();
  const email = (values.email || '').trim();
  const password = values.password || '';
  const confirmPassword = values.confirmPassword || '';

  if (!username) {
    errors.username = 'Username is required.';
  } else if (username.length < 3) {
    errors.username = 'Username must be at least 3 characters long.';
  } else if (username.length > 30) {
    errors.username = 'Username cannot exceed 30 characters.';
  } else if (!USERNAME_REGEX.test(username)) {
    errors.username = 'Only letters, numbers, and underscores are allowed.';
  }

  if (!email) {
    errors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(email)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  } else if (!password.trim()) {
    errors.password = 'Password cannot be whitespace only.';
  } else if (password.length < 6) {
    errors.password = 'Password must be at least 6 characters long.';
  } else if (password.length > 128) {
    errors.password = 'Password cannot exceed 128 characters.';
  }

  if (!confirmPassword) {
    errors.confirmPassword = 'Please confirm your password.';
  } else if (password !== confirmPassword) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return errors;
}

/**
 * Validate document file before uploading to POST /api/documents/upload.
 * @param {File | null | undefined} file
 * @returns {string} Error message or empty string when valid.
 */
export function validateUploadFile(file) {
  if (!file) {
    return 'Please choose a .pdf, .txt, or .md file to upload.';
  }

  const fileName = (file.name || '').toLowerCase();
  const hasSupportedExt = SUPPORTED_FILE_EXTENSIONS.some((ext) => fileName.endsWith(ext));
  if (!hasSupportedExt) {
    return 'Only .pdf, .txt, and .md files are supported.';
  }

  if (typeof file.size === 'number') {
    if (file.size <= 0) {
      return 'The selected file is empty.';
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return 'File exceeds the 10 MB upload limit.';
    }
  }

  return '';
}

/**
 * Validate pasted document text before uploading to POST /api/documents/upload.
 * @param {{ title?: string, text?: string }} values
 * @returns {{ title?: string, text?: string }}
 */
export function validateTextUploadForm(values) {
  const errors = {};
  const title = (values.title || '').trim();
  const text = (values.text || '').trim();

  if (title.length > 160) {
    errors.title = 'Document title cannot exceed 160 characters.';
  }

  if (!text) {
    errors.text = 'Please paste some document text to index.';
  } else if (text.length < 20) {
    errors.text = 'Document text must be at least 20 characters.';
  } else if (text.length > 200000) {
    errors.text = 'Document text cannot exceed 200,000 characters.';
  }

  return errors;
}

/**
 * Validate RAG question composer input matching server/utils/validation.js.
 * @param {string} question
 * @returns {string} Error message or empty string when valid.
 */
export function validateQuestionInput(question) {
  const trimmed = (question || '').trim();
  if (!trimmed) {
    return 'Please enter a question to ask your documents.';
  }
  if (trimmed.length < MIN_QUESTION_LENGTH || trimmed.length > MAX_QUESTION_LENGTH) {
    return `Question must be between ${MIN_QUESTION_LENGTH} and ${MAX_QUESTION_LENGTH} characters.`;
  }
  return '';
}
