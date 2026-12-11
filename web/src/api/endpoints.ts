import { del, get, patch, post, put } from "./client";
import type {
  AdminDispute, AdminStats, AdminUser, AuthResponse, Category, CreditBreakdown, CreditTx, Listing, ListingInput,
  ListingQuery, ListingStatus, Me, Notification, Paged, Profile, SkillLevel, TaskAction, TaskDetail, TaskStatus,
  TaskSummary,
} from "./types";

export const auth = {
  me: () => get<AuthResponse>("/auth/me"),
  register: (b: { email: string; password: string; displayName: string }) => post<AuthResponse>("/auth/register", b),
  login: (b: { email: string; password: string }) => post<AuthResponse>("/auth/login", b),
  logout: () => post<void>("/auth/logout"),
  verifyEmail: (token: string) => post<{ user: Me }>("/auth/verify-email", { token }),
  resendVerification: () => post<void>("/auth/resend-verification"),
  forgotPassword: (email: string) => post<void>("/auth/password/forgot", { email }),
  resetPassword: (token: string, password: string) => post<void>("/auth/password/reset", { token, password }),
  changePassword: (currentPassword: string, newPassword: string) => post<void>("/auth/password/change", { currentPassword, newPassword }),
  walletChallenge: (address: string, purpose: "LINK" | "LOGIN") =>
    post<{ nonce: string; message: string; expiresAt: string }>("/auth/wallet/challenge", { address, purpose }),
  walletLink: (nonce: string, signature: string) => post<{ user: Me }>("/auth/wallet/link", { nonce, signature }),
  walletLogin: (nonce: string, signature: string) => post<AuthResponse>("/auth/wallet/login", { nonce, signature }),
  walletUnlink: () => del<{ user: Me }>("/auth/wallet"),
};

export const profiles = {
  get: (id: string) => get<{ profile: Profile }>(`/users/${id}`),
  update: (b: Partial<Pick<Profile, "displayName" | "bio" | "location" | "avatarUrl">>) => patch<{ profile: Profile }>("/me/profile", b),
  setSkills: (skills: { name: string; level: SkillLevel }[]) => put<{ profile: Profile }>("/me/skills", { skills }),
  searchSkills: (q: string) => get<{ skills: { name: string; users: number }[] }>("/skills", { q }),
};

export const listings = {
  categories: () => get<{ categories: Category[] }>("/categories"),
  search: (q: ListingQuery) => get<Paged<Listing>>("/listings", { ...q }),
  get: (id: string) => get<{ listing: Listing }>(`/listings/${id}`),
  mine: () => get<{ items: Listing[] }>("/me/listings"),
  create: (b: ListingInput) => post<{ listing: Listing }>("/listings", b),
  update: (id: string, b: Partial<ListingInput> & { status?: ListingStatus }) => patch<{ listing: Listing }>(`/listings/${id}`, b),
};

export const credits = {
  balance: () => get<{ balance: CreditBreakdown }>("/credits/balance"),
  history: (page = 1) => get<Paged<CreditTx>>("/credits/transactions", { page }),
};

export const tasks = {
  request: (listingId: string, requirements: string, idempotencyKey: string) =>
    post<{ task: TaskDetail }>("/tasks", { listingId, requirements }, { "Idempotency-Key": idempotencyKey }),
  list: (q: { role?: "client" | "provider" | "any"; status?: TaskStatus; page?: number }) => get<Paged<TaskSummary>>("/tasks", q),
  get: (id: string) => get<{ task: TaskDetail }>(`/tasks/${id}`),
  act: (id: string, action: TaskAction, note?: string) => post<{ task: TaskDetail }>(`/tasks/${id}/actions`, { action, ...(note ? { note } : {}) }),
  review: (id: string, rating: number, comment: string) => post<{ task: TaskDetail }>(`/tasks/${id}/reviews`, { rating, comment }),
};

export const notifications = {
  list: (page = 1) => get<Paged<Notification> & { unreadCount: number }>("/notifications", { page }),
  unreadCount: () => get<Paged<Notification> & { unreadCount: number }>("/notifications", { unread: "true", pageSize: 1 }),
  markRead: (id: number) => post<void>(`/notifications/${id}/read`),
  markAllRead: () => post<void>("/notifications/read-all"),
};

export const admin = {
  stats: () => get<AdminStats>("/admin/stats"),
  users: (q: string, page = 1) => get<Paged<AdminUser>>("/admin/users", { q, page }),
  updateUser: (id: string, b: { status?: "ACTIVE" | "SUSPENDED"; role?: "USER" | "ADMIN" }) => patch<{ user: unknown }>(`/admin/users/${id}`, b),
  grant: (userId: string, amount: number, reason: string) => post<{ creditTransactionId: string }>("/admin/grants", { userId, amount, reason }),
  disputes: (status: "OPEN" | "RESOLVED" = "OPEN", page = 1) => get<Paged<AdminDispute>>("/admin/disputes", { status, page }),
  resolve: (taskId: string, outcome: "RELEASE" | "REFUND", note: string) => post(`/admin/disputes/${taskId}/resolve`, { outcome, note }),
  retryChain: (id: number) => post<void>(`/admin/chain/${id}/retry`),
};
