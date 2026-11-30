/**
 * Identity of the Test chat's pretend customer. Kept apart from test-chat.ts so the bot can use it
 * without importing (and circling back through) the code that drives the bot.
 */
import type { Contact, Prisma } from "@prisma/client";

/** Not a phone number on purpose: it can never be dialled, so nothing can ever be sent to it. */
export const TEST_PHONE = "test-customer";
export const TEST_NAME = "Test customer";
export const IMPERSONATE_PREFIX = "impersonate:";

/** Prisma filter that leaves the test customer out (contact lists, stats and the real outbox). */
export const notTestContact: Prisma.ContactWhereInput = { phone: { not: TEST_PHONE } };

export const isTestContact = (phone: string): boolean => phone === TEST_PHONE;

/**
 * Order lookups (option 5) normally use the chatting contact. When the tester chose to "pretend to be" a real
 * customer, tracking reads THAT customer's orders. Read-only: nothing is ever sent to them or changed for them.
 */
export function lookupContactId(contact: Contact): string {
  if (contact.phone === TEST_PHONE && contact.notes?.startsWith(IMPERSONATE_PREFIX)) return contact.notes.slice(IMPERSONATE_PREFIX.length);
  return contact.id;
}
