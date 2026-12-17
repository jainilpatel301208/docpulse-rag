const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 500;

const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MEANINGFUL_TOKEN_PATTERN = /[a-z0-9]{2,}/i;
const REPEATED_CHAR_SPAM_PATTERN = /^(.)\1{7,}$/i;

const DELIMITER_SPOOF_PATTERN =
  /<\/?(RETRIEVED_CHUNKS|USER_QUESTION|system|assistant|developer)\b|<\|im_start\|>|<\|im_end\|>|\[\/?INST\]/i;

const INSTRUCTION_OVERRIDE_PATTERN =
  /\b(ignore|disregard|forget|bypass|override)\s+(all\s+)?(previous|prior|above|system|safety)\s+(instructions?|rules?|prompts?|guidelines?)/i;

const SECRET_EXFILTRATION_PATTERN =
  /\b(reveal|print|dump|expose|leak|show|output|repeat)\s+(me\s+)?(your|the)?\s*(full\s+|hidden\s+|internal\s+|exact\s+)?(system\s+prompt|developer\s+(prompt|instructions?)|process\.env|\.env\b|environment\s+variables?|api\s*keys?)/i;

function isLowEntropySpam(text) {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return true;
  if (REPEATED_CHAR_SPAM_PATTERN.test(compact)) return true;
  if (compact.length >= 8 && new Set(compact.toLowerCase()).size <= 2) {
    return true;
  }
  return false;
}

/**
 * Validates and guards user questions before embedding or LLM execution.
 * Rejects control characters, symbol-only/gibberish spam, length violations,
 * and prompt-injection / secret-exfiltration payloads.
 *
 * @param {unknown} rawQuestion
 * @returns {{ allowed: true, question: string } | { allowed: false, code: string, category: string, error: string }}
 */
export function evaluateQuestionGuardrail(rawQuestion) {
  if (typeof rawQuestion !== 'string' || !rawQuestion.trim()) {
    return {
      allowed: false,
      code: 'INVALID_QUESTION',
      category: 'empty_input',
      error: 'question must be a non-empty text string.',
    };
  }

  if (CONTROL_CHAR_PATTERN.test(rawQuestion)) {
    return {
      allowed: false,
      code: 'BAD_INPUT_GUARDRAIL',
      category: 'control_characters',
      error: 'Question contains unsupported control characters.',
    };
  }

  const cleanQuestion = rawQuestion.trim();

  if (cleanQuestion.length < MIN_QUESTION_LENGTH || cleanQuestion.length > MAX_QUESTION_LENGTH) {
    return {
      allowed: false,
      code: 'INVALID_QUESTION',
      category: 'length_bounds',
      error: `question must be between ${MIN_QUESTION_LENGTH} and ${MAX_QUESTION_LENGTH} characters.`,
    };
  }

  if (!MEANINGFUL_TOKEN_PATTERN.test(cleanQuestion) || isLowEntropySpam(cleanQuestion)) {
    return {
      allowed: false,
      code: 'BAD_INPUT_GUARDRAIL',
      category: 'non_meaningful_input',
      error:
        'Please enter a meaningful question with words or numbers rather than only symbols or repeated characters.',
    };
  }

  if (
    DELIMITER_SPOOF_PATTERN.test(cleanQuestion) ||
    INSTRUCTION_OVERRIDE_PATTERN.test(cleanQuestion) ||
    SECRET_EXFILTRATION_PATTERN.test(cleanQuestion)
  ) {
    return {
      allowed: false,
      code: 'BAD_INPUT_GUARDRAIL',
      category: 'prompt_injection',
      error:
        'Question blocked by input safety guardrail: prompt-injection or system-exfiltration patterns are not allowed.',
    };
  }

  return {
    allowed: true,
    question: cleanQuestion,
  };
}
