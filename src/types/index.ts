export type Priority = 'none' | 'urgent' | 'high' | 'medium' | 'low';
export type Theme = 'dark' | 'light';
export type ViewMode = 'board' | 'table' | 'calendar' | 'timeline';
export type Visibility = 'Private' | 'Workspace' | 'Public';

export interface Label {
  id: string;
  name: string;
  color: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Member {
  id: string;
  name: string;
  color: string;
  role: 'Admin' | 'Member';
  status?: 'pending' | 'joined';
}

export interface Card {
  id: string;
  title: string;
  description: string;
  priority: Priority;
  labels: Label[];
  checklist: ChecklistItem[];
  dueDate: string | null;
  assigneeIds: string[];
  createdAt: string;
  coverImage?: string;
  coverColor?: string;

  reminderAt?: string | null;
  /** When the card was ticked off. Completed cards show in their column's Completed section. */
  completedAt?: string | null;
  /** Timeline view: when work starts. The due date is when it ends. */
  startDate?: string | null;
  /** Completing a repeating card creates the next one */
  recurrence?: Recurrence;
  /** Planned and logged effort, in minutes */
  estimateMinutes?: number;
  timeSpentMinutes?: number;
  /** Values of the board's custom fields, keyed by field id */
  customFields?: Record<string, CustomFieldValue>;
  /** Number of files attached (display only; the files load when the card opens) */
  attachmentCount?: number;
}

export type Recurrence = '' | 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';

export type CustomFieldType = 'text' | 'number' | 'date' | 'select' | 'checkbox';
export type CustomFieldValue = string | number | boolean | null;

export interface CustomFieldOption {
  id: string;
  label: string;
  color: string;
}

export interface CustomFieldDef {
  id: string;
  name: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
}

export type RelationType = 'blocks' | 'relates';

/** "blocks": fromCardId must be finished before toCardId can start */
export interface CardRelation {
  id: string;
  type: RelationType;
  fromCardId: string;
  toCardId: string;
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
  uploadedById?: string;
  uploadedBy?: { name: string | null; username: string | null };
}

export interface TimeEntry {
  id: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number;
  note: string;
  userId: string;
  user?: { name: string | null; username: string | null };
}

export type ColumnSort = 'manual' | 'dueDate' | 'priority' | 'newest';

/** Per-column options from the Column settings dialog */
export interface ColumnSettings {
  /** How the column orders its cards. Missing = manual (drag to arrange). */
  sortBy?: ColumnSort;
  /** Priority given to cards created in this column */
  defaultPriority?: Priority;
  /** Label given to cards created in this column */
  defaultLabel?: Label | null;
  /** Cards moved into this column are marked completed */
  autoComplete?: boolean;
}

export interface Column {
  id: string;
  title: string;
  cardIds: string[];
  color: string;
  icon?: string;
  wipLimit?: number;
  settings?: ColumnSettings;
}

export interface Board {
  id: string;
  title: string;
  slug: string;
  color: string;
  visibility: Visibility;
  members: Member[];
  columns: Column[];
  cards: Record<string, Card>;
  createdAt: string;
  ownerUsername?: string;
  background?: string;
  backgroundType?: 'color' | 'gradient' | 'image';
  isArchived?: boolean;
  isFavorite?: boolean;
  /** Custom label colours saved on this board for reuse */
  labelColors?: string[];
  /** Workspace that holds this board, if any */
  workspaceId?: string | null;
  /** Field definitions shown on every card of this board */
  customFields?: CustomFieldDef[];
  /** Dependencies between this board's cards */
  relations?: CardRelation[];
}

export type WorkspaceRole = 'Owner' | 'Admin' | 'Member';

/** A workspace the signed-in user belongs to (from /api/workspaces) */
export interface Workspace {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  memberCount: number;
  boardCount: number;
  createdAt: string;
}

/** What an activity or audit entry recorded. The keys depend on the action. */
export interface ActivityDetails {
  cardTitle?: string;
  columnTitle?: string;
  boardTitle?: string;
  fromColumn?: string;
  toColumn?: string;
  email?: string;
  name?: string;
  boardId?: string;
  cardId?: string;
  fields?: string[];
  count?: number;
  [key: string]: unknown;
}

export interface Activity {
  id: string;
  action: string;
  details: ActivityDetails;
  createdAt: string;
  boardId: string;
  cardId?: string | null;
  userId: string;
  user?: { name: string; username: string; image?: string };
}

export interface Comment {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  cardId: string;
  userId: string;
  user?: { name: string; username: string; image?: string };
}

export interface Automation {
  id: string;
  name: string;
  isActive: boolean;
  trigger: AutomationTrigger;
  condition: AutomationCondition;
  action: AutomationAction;
  actionConfig: AutomationConfig;
  boardId: string;
}

/** Narrows when a rule runs (all optional; empty = always) */
export interface AutomationCondition {
  columnId?: string;
  labelName?: string;
  memberId?: string;
  priority?: string;
}

/** Settings for a rule's action */
export interface AutomationConfig {
  targetColumnId?: string;
  priority?: string;
  daysFromNow?: number;
  memberId?: string;
  labelName?: string;
  labelColor?: string;
  text?: string;
}

export type AutomationTrigger =
  | 'card_moved_to' | 'due_date_passed' | 'checklist_completed' | 'card_created'
  | 'label_added' | 'card_assigned' | 'card_completed' | 'priority_changed';
export type AutomationAction =
  | 'move_card' | 'set_priority' | 'complete_checklist' | 'set_due_date'
  | 'assign_member' | 'add_label' | 'remove_label' | 'add_comment' | 'notify_member' | 'mark_complete';


export interface AppState {
  boards: Board[];
  activeBoardId: string | null;
  selectedCardIds: string[];
}
