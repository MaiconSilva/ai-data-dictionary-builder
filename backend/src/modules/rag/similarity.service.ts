export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) {
    throw new Error("Embedding vectors must have the same dimensions");
  }

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      throw new Error("Embedding contains a non-finite value");
    }
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }

  const denominator = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  if (!Number.isFinite(denominator) || denominator === 0) {
    throw new Error("Embedding norm is invalid");
  }

  const score = dot / denominator;
  if (!Number.isFinite(score)) {
    throw new Error("Cosine similarity is invalid");
  }
  return score;
}
