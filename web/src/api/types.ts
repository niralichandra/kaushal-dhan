/** Response shapes of the Kaushal Dhan API (see server/src/modules). */

export type Role = "USER" | "ADMIN";

export interface Me {
  id: string;
  email: string;
  emailVerified: boolean;
  role: Role;
  displayName: string;
  walletAddress: string | null;
}

export interface AuthResponse {
  user: Me;
  csrfToken: string;
}

export interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export type SkillLevel = "BEGINNER" | "INTERMEDIATE" | "EXPERT";

export interface Profile {
  id: string;
  displayName: string;
  bio: string;
  location: string;
  avatarUrl: string | null;
  memberSince: string;
  skills: { name: string; level: SkillLevel }[];
  completedTasks: number;
  rating: { average: number | null; count: number };
  recentReviews: { rating: number; comment: string; createdAt: string; reviewerName: string }[];
}

export interface Category {
  slug: string;
  name: string;
  listingCount: number;
}

export type ListingStatus = "ACTIVE" | "PAUSED" | "ARCHIVED";

export interface Faq {
  question: string;
  answer: string;
}

export interface Listing {
  id: string;
  providerId: string;
  providerName: string;
  categorySlug: string;
  categoryName: string;
  title: string;
  description: string;
  priceKsc: number;
  deliveryDays: number;
  status: ListingStatus;
  createdAt: string;
  updatedAt: string;
  ratingAverage: number | null;
  ratingCount: number;
  /** Only on the listing detail (GET /listings/:id), not in search results. */
  faqs?: Faq[];
}

export type ListingSort = "newest" | "price_asc" | "price_desc" | "rating";

export interface ListingQuery {
  q?: string;
  category?: string;
  skill?: string;
  provider?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: ListingSort;
  page?: number;
  pageSize?: number;
}

export interface ListingInput {
  title: string;
  description: string;
  category: string;
  priceKsc: number;
  deliveryDays: number;
  faqs?: Faq[];
}

export interface CreditBreakdown {
  available: number;
  reserved: number;
  pendingIncoming: number;
  earned: number;
  spent: number;
  refunded: number;
  promotional: number;
  purchased: 0;
}

export type CreditTxType = "ISSUANCE_STARTER" | "ISSUANCE_ADMIN" | "ESCROW_RESERVE" | "ESCROW_RELEASE" | "ESCROW_REFUND";

export interface CreditTx {
  id: string;
  type: CreditTxType;
  direction: "IN" | "OUT";
  amount: number;
  taskId: string | null;
  reason: string | null;
  createdAt: string;
  chainStatus: "QUEUED" | "SUBMITTED" | "CONFIRMED" | "FAILED" | null;
  chainTxHash: string | null;
}

export type TaskStatus =
  | "REQUESTED" | "ACCEPTED" | "IN_PROGRESS" | "SUBMITTED" | "COMPLETED" | "REJECTED" | "CANCELLED" | "DISPUTED";
export type TaskAction = "accept" | "reject" | "start" | "submit" | "complete" | "request_revision" | "cancel" | "dispute";

export interface TaskSummary {
  id: string;
  listingId: string;
  title: string;
  scope: string;
  requirements: string;
  priceKsc: number;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  clientId: string;
  clientName: string;
  providerId: string;
  providerName: string;
  escrowStatus: "HELD" | "RELEASED" | "REFUNDED" | null;
}

export interface TaskEvent {
  action: string;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  note: string | null;
  createdAt: string;
  /** Null when the platform itself acted (automatic release). */
  actorId: string | null;
  actorName: string | null;
}

export interface TaskDetail extends TaskSummary {
  /** When an unanswered delivery is paid out automatically; null if that doesn't apply. */
  autoReleaseAt: string | null;
  events: TaskEvent[];
  dispute: {
    openedBy: string;
    reason: string;
    status: "OPEN" | "RESOLVED";
    outcome: "RELEASE" | "REFUND" | null;
    resolutionNote: string | null;
    createdAt: string;
    resolvedAt: string | null;
  } | null;
  reviews: { reviewerId: string; revieweeId: string; rating: number; comment: string; createdAt: string }[];
}

export interface Notification {
  id: number;
  type: string;
  data: Record<string, unknown> & { taskId?: string; title?: string };
  readAt: string | null;
  createdAt: string;
}

export interface AdminStats {
  users: { total: number; verified: number };
  listings: { active: number };
  tasks: { status: TaskStatus; count: number }[];
  openDisputes: number;
  credits: {
    totalIssued: number;
    issuanceCap: number;
    issuanceByType: { type: string; total: number; count: number }[];
    heldInEscrow: number;
    ledgerBalanced: boolean;
  };
  chain: {
    enabled: boolean;
    outbox: { status: string; count: number }[];
    /** Oldest unconfirmed entry: the worker processes strictly in order, so everything else waits on it. */
    head: { id: number; action: string; status: string; attempts: number; lastError: string | null; nextAttemptAt: string | null; createdAt: string } | null;
  };
}

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "ACTIVE" | "SUSPENDED";
  emailVerified: boolean;
  availableKsc: number;
  createdAt: string;
}

export interface AdminDispute {
  taskId: string;
  title: string;
  priceKsc: number;
  reason: string;
  status: "OPEN" | "RESOLVED";
  outcome: "RELEASE" | "REFUND" | null;
  createdAt: string;
  openedBy: string;
  clientId: string;
  clientName: string;
  providerId: string;
  providerName: string;
}
