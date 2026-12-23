export interface Drawing {
  id: string;
  ownerId: string;
  r2Key: string;
  originalPath: string;
  originalFilename: string;
  directoryPath: string;
  sizeBytes: number;
  width: number;
  height: number;
  mimeType: string;
  dHash: string;
  tagIds: string[];
  trashed: boolean;
  trashedAt: number;
  aiAnalyzed: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArchiveCollection {
  id: string;
  ownerId: string;
  name: string;
  drawingIds: string[];
  locked: boolean;
  isAiSuggested: boolean;
  trashed: boolean;
  trashedAt: number;
  lastViewedAt: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArchiveTag {
  id: string;
  ownerId: string;
  name: string;
  trashed: boolean;
  trashedAt: number;
  lastViewedAt: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArchiveMeta {
  ownerId: string;
  totalImages: number;
  totalBytes: number;
  r2PublicBaseUrl: string;
  useCfTransform: boolean;
  workerUploadUrl: string;
}

export interface PermanentlyDeletedRecord {
  id: string;
  originalFilename: string;
  originalPath: string;
  r2Key: string;
  r2PreviewUrl: string;
  deletedAt: number;
}

export type ViewLevel = 'top' | 'middle' | 'bottom';

export type CategoryKind = 'trash' | 'collection' | 'tag';

export interface CategoryRef {
  kind: CategoryKind;
  id?: string; // collectionId or tagId
}

export type TrashEntry =
  | { entryType: 'collection'; id: string; trashedAt: number; collection: ArchiveCollection }
  | { entryType: 'tag'; id: string; trashedAt: number; tag: ArchiveTag }
  | { entryType: 'drawing'; id: string; trashedAt: number; drawing: Drawing };

export interface ClipboardState {
  mode: 'copy' | 'cut';
  itemType: 'drawing' | 'collection' | 'tag';
  ids: string[];
  sourceCategory: CategoryRef | null;
}

export interface UndoCommand {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

export interface ProposedSequence {
  name: string;
  rationale: string;
  drawingIds: string[];
}

export interface ApprovedUser {
  email: string;
  addedBy: string;
  createdAtMs: number;
}

export type UserRole = 'public' | 'approved' | 'owner';
