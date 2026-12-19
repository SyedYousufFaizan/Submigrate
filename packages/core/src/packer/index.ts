// Packer public surface (SPEC §12).
export { pack, packRepository, RepoTooLargeError, END_MARKER, SECTION_TITLES, type PackRepositoryOptions, type PackRepositoryResult } from "./pack";
export { isTestPath, detectSourceLanguage } from "./classify";
export { walkRepo, normalizeText, byteCompare, type RepoFile, type SkippedFile, type WalkResult } from "./walk";
export { cloneRepo, headSha, history, isGitRepo, estTokensForBytes, type HistoryResult } from "./git";
export { referenceCandidates, fillReference, frameFile, normalizeLanguage, GO_PRIORITY, GO_EXTENDED, type RefCandidate, type RefSelected } from "./reference";
