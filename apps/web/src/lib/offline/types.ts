import type { api } from "@marginalia/backend/convex/_generated/api";
import type { MarkColor, MarkKind } from "@marginalia/backend/mark-colours";
import type { ReadingCheckpoint } from "@marginalia/backend/reading-activity";
import type { FunctionArgs } from "convex/server";
import type { AnnotationKind } from "../margin-kinds";

export interface OfflineSession {
  readerId: string;
  isOwner: boolean;
  email?: string;
  name?: string;
  lastVerifiedAt: number;
}

export interface OfflineMeta {
  readerId: string;
  lastSyncedAt: number | null;
  syncedCount: number;
  totalCount: number;
  syncedBooks: number;
  imagesPending?: boolean;
  readingTimeZone?: string;
}

export interface OfflineAnnotation {
  _id: string;
  type: "cross_reference" | "context" | "tension" | "question" | "fallacy";
  fallacyName?: string;
  articleRefId?: string;
  anchorText: string;
  anchorStartOffset: number;
  anchorEndOffset: number;
  relevanceScore: number;
  content: string;
  notePath?: string;
  noteExcerpt?: string;
}

export interface OfflineHighlight {
  _id: string;
  articleId: string;
  kind: MarkKind;
  color?: MarkColor;
  text: string;
  occurrence?: number;
  paragraphIndex?: number;
  unitIndex?: number;
  createdAt: number;
}

export interface OfflineNote {
  _id: string;
  articleId: string;
  selectedText: string;
  highlightId?: string;
  paragraphIndex?: number;
  occurrence?: number;
  selectedStartOffset?: number;
  selectedEndOffset?: number;
  unitIndex?: number;
  annotationId?: string;
  prompt?: string;
  contentPlain: string;
  bodyDeferred?: boolean;
  legacyCopy?: string;
  content: string;
  fullContentPlain: string;
  legacyOversized?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface OfflineThreadTurn {
  role: "user" | "assistant";
  content: string;
}

export interface OfflineThread {
  _id: string;
  articleId: string;
  answerId?: string;
  model?: string;
  paragraphEnd?: number;
  mode: "explain" | "simplify" | "define" | "ask" | "article";
  selection: string;
  question?: string;
  paragraphIndex?: number;
  occurrence?: number;
  unitIndex?: number;
  annotation?: { id: string; type: AnnotationKind; fallacyName?: string };
  preview: string;
  turnCount: number;
  questionCount: number;
  legacyCopies: string[];
  keptAt?: number;
  summaryDefinition?: boolean;
  createdAt: number;
  updatedAt: number;
  turns: OfflineThreadTurn[];
}

export interface OfflineArticleData {
  _id: string;
  title: string;
  url: string;
  author?: string;
  content?: string;
  contentHtml?: string;
  wordCount?: number;
  estimatedReadMinutes?: number;
  annotationStatus: "pending" | "annotated" | "failed" | "skipped" | "deferred";
  extractionStatus: "pending" | "extracted" | "failed";
  uploadedFileName?: string;
  bookUnitCount?: number;
  finishedAt?: number;
  bible?: {
    reference: string;
    translation: string;
    copyright: string;
    displayVersionId?: number;
    displayVersionName?: string;
  };
  skipReason?: "no_provider" | "bible_disabled" | "licensed_bible_read_only";
}

export interface OfflineFeed {
  _id: string;
  title: string;
  isActive: boolean;
}

export interface OfflineBookOutlineItem {
  title: string;
  minutes: number;
  chapter?: string;
}

export interface OfflineBookProgress {
  unit: number;
  scroll: number;
  paragraph?: number;
  finishedThrough: number;
  nextUnit: number;
  lastReadAt?: number;
}

export interface OfflineArticleResume {
  percent: number;
  paragraphIndex?: number;
  lastActivityAt: number;
}

export interface ReadPlace {
  unitIndex?: number;
  percent: number;
  paragraphIndex?: number;
  readAt: number;
}

export interface OfflineArticleRecord {
  articleId: string;
  readerId: string;
  manifestVersion: string;
  source?: string;
  excerpt?: string;
  createdAt: number;
  syncedAt: number;
  article: OfflineArticleData;
  feed: OfflineFeed | null;
  readingTimeZone?: string;
  isBook: boolean;
  bookOutline: OfflineBookOutlineItem[] | null;
  bookSummaries: (string | null)[] | null;
  bookProgress: OfflineBookProgress | null;
  imageUrls: string[];
  resume: OfflineArticleResume | null;
  isLoved: boolean;
  summary: unknown | null;
  reflection: unknown | null;
  annotations: OfflineAnnotation[];
  highlights: OfflineHighlight[];
  notes: OfflineNote[];
  threads: OfflineThread[];
}

export interface OfflineBookUnitRecord {
  id: string;
  readerId: string;
  articleId: string;
  unitIndex: number;
  unitKey: string;
  unitTitle: string;
  chapter?: string;
  bookFormat: "pdf" | "epub";
  content: string;
  contentHtml: string;
  wordCount: number;
  estimatedReadMinutes: number;
  annotationStatus: "pending" | "annotated" | "failed" | "skipped" | "deferred";
  revision?: number;
  annotations: OfflineAnnotation[];
  highlights: OfflineHighlight[];
  notes: OfflineNote[];
  threads: OfflineThread[];
  syncedAt: number;
}

export type OfflineAnswer = Omit<
  FunctionArgs<typeof api.companionThreads.keep>,
  "articleId" | "unitIndex"
>;
export type OfflineLookup = Omit<
  FunctionArgs<typeof api.lookups.record>,
  "articleId" | "unitIndex"
>;

export type OfflineMutationPayload =
  | {
      type: "answer.keep";
      articleId: string;
      unitIndex?: number;
      answer: OfflineAnswer;
    }
  | {
      type: "answer.update";
      articleId: string;
      unitIndex?: number;
      threadId: string;
      turns: OfflineThreadTurn[];
      model?: string;
    }
  | {
      type: "lookup.record";
      articleId: string;
      unitIndex?: number;
      lookup: OfflineLookup;
    }
  | {
      type: "highlight.create";
      clientKey: string;
      articleId: string;
      unitIndex?: number;
      kind: MarkKind;
      color: MarkColor;
      text: string;
      occurrence?: number;
      paragraphIndex?: number;
    }
  | {
      type: "highlight.setColor";
      highlightId: string;
      articleId: string;
      unitIndex?: number;
      color: MarkColor;
    }
  | {
      type: "highlight.remove";
      highlightId: string;
      articleId: string;
      unitIndex?: number;
    }
  | {
      type: "note.create";
      clientKey: string;
      articleId: string;
      unitIndex?: number;
      selectedText: string;
      selectedStartOffset?: number;
      selectedEndOffset?: number;
      annotationId?: string;
      prompt?: string;
      content: string;
      contentPlain: string;
    }
  | {
      type: "note.update";
      noteId: string;
      articleId: string;
      unitIndex?: number;
      content: string;
      contentPlain: string;
    }
  | {
      type: "note.remove";
      noteId: string;
      articleId: string;
      unitIndex?: number;
    }
  | {
      type: "marginNote.keep";
      clientKey: string;
      annotationId: string;
      articleId: string;
      unitIndex?: number;
      paragraphIndex?: number;
      kind: AnnotationKind;
      fallacyName?: string;
      selection: string;
      content: string;
    }
  | {
      type: "answer.remove";
      threadId: string;
      articleId: string;
      unitIndex?: number;
    }
  | {
      type: "article.finish";
      articleId: string;
      finishedAt: number;
      checkpoints: ReadingCheckpoint[];
    }
  | {
      type: "article.archive";
      articleId: string;
      finishedAt: number;
    }
  | {
      type: "article.restore";
      articleId: string;
      expectedFinishedAt?: number;
    }
  | {
      type: "book.recordProgress";
      articleId: string;
      unitIndex: number;
      unitKey?: string;
      scrollPercent: number;
      paragraphIndex?: number;
    };

export type OfflineMutation = OfflineMutationPayload & {
  id: string;
  readerId: string;
  createdAt: number;
  attempts: number;
  lastError?: string;
  sending?: boolean;
  blocked?: boolean;
};

export interface OfflineOutboxState {
  entries: OfflineMutation[];
  ids: Record<string, string>;
}

export interface OfflineSyncStatus {
  isOnline: boolean;
  isOfflineMode: boolean;
  downloadsOn: boolean;
  syncing: boolean;
  savingImages: boolean;
  syncedCount: number;
  totalCount: number;
  syncedBooks: number;
  pendingWrites: number;
  isDetached: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
}
