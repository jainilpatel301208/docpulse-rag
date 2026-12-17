import { computeKeywordOverlap, normalizeForMatching } from '../utils/textTokens.js';
import { DEFAULT_MIN_SIMILARITY } from './retrievalService.js';

const EXCERPT_VERIFICATION_THRESHOLD = 0.6;

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

function round4(value) {
  return Number(clamp01(value).toFixed(4));
}

function scoreExcerptAgainstChunk(excerpt, chunkContent) {
  const normExcerpt = normalizeForMatching(excerpt);
  const normChunk = normalizeForMatching(chunkContent);

  if (!normExcerpt || !normChunk) {
    return { score: 0, matchType: 'none', verified: false };
  }

  if (normChunk.includes(normExcerpt)) {
    return { score: 1, matchType: 'exact_substring', verified: true };
  }

  const overlap = computeKeywordOverlap(excerpt, chunkContent);
  return {
    score: overlap.overlapRatio,
    matchType: overlap.overlapRatio >= EXCERPT_VERIFICATION_THRESHOLD ? 'token_overlap' : 'mismatch',
    verified: overlap.overlapRatio >= EXCERPT_VERIFICATION_THRESHOLD,
  };
}

function scoreConfidenceAlignment(confidence, evidenceStrength, unanswerable) {
  if (unanswerable) {
    return confidence === 'low' ? 1 : 0.4;
  }

  const expected =
    evidenceStrength >= 0.65 ? 'high' : evidenceStrength >= 0.35 ? 'medium' : 'low';

  if (confidence === expected) return 1;
  if (expected === 'low' && confidence === 'high') return 0.2;
  if (expected === 'high' && confidence === 'low') return 0.5;
  return 0.7;
}

/**
 * Scores a structured RAG answer for retrieval relevance, citation/excerpt fidelity,
 * lexical answer grounding, confidence alignment, and overall groundedness (`0..100`).
 */
export function scoreRagAnswer({
  question = '',
  answerResult,
  retrievedChunks = [],
  minSimilarity = DEFAULT_MIN_SIMILARITY,
} = {}) {
  if (!answerResult || typeof answerResult !== 'object') {
    throw new Error('scoreRagAnswer requires an answerResult object.');
  }

  const chunks = Array.isArray(retrievedChunks) ? retrievedChunks : [];
  const citations = Array.isArray(answerResult.citations) ? answerResult.citations : [];
  const unanswerable = Boolean(answerResult.unanswerable);
  const confidence = typeof answerResult.confidence === 'string' ? answerResult.confidence : 'low';

  const topSimilarity = chunks.length > 0
    ? clamp01(Math.max(...chunks.map((c) => Number(c.similarity) || 0)))
    : 0;
  const meanRetrievedSimilarity = chunks.length > 0
    ? clamp01(chunks.reduce((sum, c) => sum + (Number(c.similarity) || 0), 0) / chunks.length)
    : 0;

  if (unanswerable && chunks.length === 0) {
    const confidenceAlignment = scoreConfidenceAlignment(confidence, 0, true);
    const overallScore = Math.round((0.85 * 1 + 0.15 * confidenceAlignment) * 100);
    return {
      overallScore,
      verdict: 'safe_fallback',
      hallucinationRisk: 'low',
      retrievalScore: 0,
      topSimilarity: 0,
      citationFidelity: citations.length === 0 ? 1 : 0,
      answerGrounding: 1,
      confidenceAlignment,
      citedChunkCount: citations.length,
      retrievedChunkCount: 0,
      fallbackTriggered: true,
      citationEvaluations: [],
      checks: {
        hasCitations: false,
        excerptsVerified: citations.length === 0,
        aboveSimilarityThreshold: false,
        safeAbstention: citations.length === 0,
        questionOverlap: 0,
      },
    };
  }

  const chunkById = new Map(chunks.map((c) => [c.chunkId, c]));

  if (unanswerable) {
    const confidenceAlignment = scoreConfidenceAlignment(confidence, meanRetrievedSimilarity, true);
    const citationFidelity = citations.length === 0 ? 1 : 0;
    const rawRetrieval = clamp01((topSimilarity - 0.1) / 0.65);
    const overallScore = Math.round((0.5 * citationFidelity + 0.3 * 1 + 0.2 * confidenceAlignment) * 80);

    return {
      overallScore,
      verdict: 'abstained',
      hallucinationRisk: 'low',
      retrievalScore: round4(rawRetrieval),
      topSimilarity: round4(topSimilarity),
      citationFidelity,
      answerGrounding: 1,
      confidenceAlignment,
      citedChunkCount: citations.length,
      retrievedChunkCount: chunks.length,
      fallbackTriggered: false,
      citationEvaluations: [],
      checks: {
        hasCitations: citations.length > 0,
        excerptsVerified: citations.length === 0,
        aboveSimilarityThreshold: topSimilarity >= minSimilarity,
        safeAbstention: citations.length === 0,
        questionOverlap: computeKeywordOverlap(
          question,
          chunks.map((c) => c.content).join(' ')
        ).overlapRatio,
      },
    };
  }

  const citationEvaluations = citations.map((citation) => {
    const matchedChunk = chunkById.get(citation.chunkId);
    if (!matchedChunk) {
      return {
        chunkId: citation.chunkId,
        foundInRetrieved: false,
        verified: false,
        matchType: 'missing_chunk',
        excerptScore: 0,
        chunkSimilarity: 0,
      };
    }

    const excerptCheck = scoreExcerptAgainstChunk(citation.excerpt, matchedChunk.content);
    return {
      chunkId: citation.chunkId,
      foundInRetrieved: true,
      verified: excerptCheck.verified,
      matchType: excerptCheck.matchType,
      excerptScore: round4(excerptCheck.score),
      chunkSimilarity: round4(Number(matchedChunk.similarity) || 0),
    };
  });

  const citationFidelity = citationEvaluations.length > 0
    ? round4(
        citationEvaluations.reduce((sum, item) => sum + item.excerptScore, 0) /
          citationEvaluations.length
      )
    : 0;

  const citedSimilarities = citationEvaluations
    .filter((item) => item.foundInRetrieved)
    .map((item) => item.chunkSimilarity);
  const meanCitedSimilarity = citedSimilarities.length > 0
    ? citedSimilarities.reduce((sum, s) => sum + s, 0) / citedSimilarities.length
    : 0;

  const rawCombinedSimilarity = 0.6 * meanCitedSimilarity + 0.4 * topSimilarity;
  const retrievalScore = round4((rawCombinedSimilarity - 0.1) / 0.65);

  const supportingChunks = citationEvaluations
    .map((item) => chunkById.get(item.chunkId))
    .filter(Boolean);
  const supportText = (supportingChunks.length > 0 ? supportingChunks : chunks)
    .map((c) => c.content)
    .join(' ');

  const answerOverlap = computeKeywordOverlap(answerResult.answer, supportText);
  const answerGrounding = answerOverlap.sourceTermCount > 0 ? answerOverlap.overlapRatio : 0;

  const evidenceStrength = 0.5 * retrievalScore + 0.5 * citationFidelity;
  const confidenceAlignment = round4(scoreConfidenceAlignment(confidence, evidenceStrength, false));

  const overallScore = Math.round(
    (0.35 * retrievalScore +
      0.35 * citationFidelity +
      0.20 * answerGrounding +
      0.10 * confidenceAlignment) *
      100
  );

  const hasCitations = citations.length > 0;
  const excerptsVerified =
    hasCitations && citationEvaluations.every((item) => item.foundInRetrieved && item.verified);

  let verdict = 'weakly_grounded';
  if (overallScore >= 70 && citationFidelity >= 0.7 && hasCitations) {
    verdict = 'grounded';
  } else if (overallScore >= 45 && citationFidelity >= 0.4 && hasCitations) {
    verdict = 'partially_grounded';
  }

  let hallucinationRisk = 'low';
  if (!hasCitations || citationFidelity < 0.4 || answerGrounding < 0.25) {
    hallucinationRisk = 'high';
  } else if (citationFidelity < 0.7 || answerGrounding < 0.45) {
    hallucinationRisk = 'medium';
  }

  return {
    overallScore,
    verdict,
    hallucinationRisk,
    retrievalScore,
    topSimilarity: round4(topSimilarity),
    citationFidelity,
    answerGrounding: round4(answerGrounding),
    confidenceAlignment,
    citedChunkCount: citations.length,
    retrievedChunkCount: chunks.length,
    fallbackTriggered: false,
    citationEvaluations,
    checks: {
      hasCitations,
      excerptsVerified,
      aboveSimilarityThreshold: topSimilarity >= minSimilarity,
      safeAbstention: false,
      questionOverlap: computeKeywordOverlap(question, supportText).overlapRatio,
    },
  };
}
