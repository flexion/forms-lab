import type {
  AccessEntry,
  UserEmail,
  UserProfile,
} from '../../../../services/auth'
import { contactEmail } from '../../../../services/auth'
import type { AdminUserRow, ApprovalEmailStatus } from './components'

const dateFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** Epoch seconds or an ISO string → "Dec 4, 2026"; null when absent or unparseable. */
export function formatDate(value: number | string | null): string | null {
  if (value === null || value === '') return null
  const date =
    typeof value === 'number' ? new Date(value * 1000) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date)
}

/**
 * An http(s) URL safe to put in an href, or null. GitHub's `blog` field is
 * free text and often has no scheme ("example.org"); anything with a
 * non-http scheme (e.g. `javascript:`) is never linked.
 */
export function safeWebUrl(value: string | null): string | null {
  const raw = value?.trim()
  if (!raw) return null
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  try {
    const url = new URL(candidate)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? candidate
      : null
  } catch {
    return null
  }
}

function profileUrl(login: string, htmlUrl: string | null): string {
  return htmlUrl?.startsWith('https://github.com/')
    ? htmlUrl
    : `https://github.com/${encodeURIComponent(login)}`
}

function approvalEmailStatus(entry: AccessEntry): ApprovalEmailStatus {
  if (entry.approvalEmailSentAt !== null) {
    return {
      sent: true,
      date: formatDate(entry.approvalEmailSentAt) ?? 'unknown date',
    }
  }
  if (entry.approvalEmailError !== null) {
    return { sent: false, reason: entry.approvalEmailError }
  }
  return null
}

function emailView(e: UserEmail) {
  return { address: e.email, primary: e.primary, verified: e.verified }
}

/** Everything the admin page shows about one access entry. */
export function toAdminUserRow(
  entry: AccessEntry,
  profile: UserProfile | null,
): AdminUserRow {
  const contact = profile ? contactEmail(profile) : null
  const contactRecord = profile?.emails.find((e) => e.email === contact)
  const blog = profile?.blog?.trim() || null
  return {
    login: entry.login,
    name: profile?.name || entry.login,
    avatarUrl: profile?.avatarUrl || null,
    source: entry.source,
    requestedDate: formatDate(entry.requestedAt),
    decidedBy: entry.decidedBy,
    contactEmail: contactRecord ? emailView(contactRecord) : null,
    otherEmails: (profile?.emails ?? [])
      .filter((e) => e.email !== contact)
      .map(emailView),
    bio: profile?.bio?.trim() || null,
    publicEmail: linkableEmail(profile?.publicEmail ?? null),
    socialHandle: socialHandleView(profile?.twitterUsername ?? null),
    company: profile?.company || null,
    location: profile?.location || null,
    blog: blog ? { label: blog, href: safeWebUrl(blog) } : null,
    profileUrl: profileUrl(entry.login, profile?.htmlUrl ?? null),
    githubCreatedDate: formatDate(profile?.githubCreatedAt ?? null),
    note: entry.note,
    approvalEmail: approvalEmailStatus(entry),
  }
}

/**
 * GitHub's public profile email, linked as mailto only when it is a plain
 * address (no spaces or query characters that could add mailto headers).
 */
function linkableEmail(
  email: string | null,
): { label: string; href: string | null } | null {
  const value = email?.trim()
  if (!value) return null
  const plain = /^[^\s@?&#]+@[^\s@?&#]+$/.test(value)
  return { label: value, href: plain ? `mailto:${value}` : null }
}

/** GitHub's `twitter_username`, linked only when it is a valid X handle. */
function socialHandleView(
  handle: string | null,
): { label: string; href: string | null } | null {
  const value = handle?.trim().replace(/^@/, '')
  if (!value) return null
  const valid = /^[A-Za-z0-9_]{1,15}$/.test(value)
  return { label: `@${value}`, href: valid ? `https://x.com/${value}` : null }
}
