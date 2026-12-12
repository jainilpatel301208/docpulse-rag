const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can', 'could',
  'did', 'do', 'does', 'doing', 'done', 'for', 'from', 'had', 'has', 'have', 'having',
  'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it',
  'its', 'just', 'may', 'might', 'more', 'most', 'must', 'my', 'no', 'nor', 'not', 'of',
  'on', 'only', 'or', 'other', 'our', 'out', 'over', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'to', 'too', 'under', 'up', 'use', 'using', 'very', 'was', 'we',
  'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will', 'with',
  'would', 'you', 'your',
]);

function normalizeStem(token) {
  if (/^\d+$/.test(token) || token.length <= 3) {
    return token;
  }
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (/(ses|xes|zes|ches|shes)$/.test(token) && token.length > 4) {
    return token.slice(0, -2);
  }
  if (token.endsWith('s') && !/(ss|us|is)$/.test(token)) {
    return token.slice(0, -1);
  }
  if (token.endsWith('ing') && token.length > 5) {
    return token.slice(0, -3);
  }
  if (token.endsWith('ed') && token.length > 4) {
    return token.slice(0, -2);
  }
  return token;
}

/**
 * Extracts normalized lowercase alphanumeric tokens, excluding common stopwords
 * and single-character noise (while keeping meaningful numbers like "5" or "21").
 */
export function tokenizeMeaningfulTerms(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return [];
  }

  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((token) => {
      if (!token) return false;
      if (/^\d+$/.test(token)) return true;
      return token.length >= 2 && !STOPWORDS.has(token);
    })
    .map(normalizeStem);
}

/**
 * Normalizes whitespace and casing for substring containment checks.
 */
export function normalizeForMatching(text) {
  if (typeof text !== 'string') {
    return '';
  }
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Computes the fraction of unique meaningful terms in `sourceText` that appear in `targetText`.
 */
export function computeKeywordOverlap(sourceText, targetText) {
  const sourceTerms = [...new Set(tokenizeMeaningfulTerms(sourceText))];
  if (sourceTerms.length === 0) {
    return {
      overlapRatio: 0,
      matchedTerms: [],
      sourceTermCount: 0,
    };
  }

  const targetTermSet = new Set(tokenizeMeaningfulTerms(targetText));
  const matchedTerms = sourceTerms.filter((term) => targetTermSet.has(term));

  return {
    overlapRatio: Number((matchedTerms.length / sourceTerms.length).toFixed(4)),
    matchedTerms,
    sourceTermCount: sourceTerms.length,
  };
}
