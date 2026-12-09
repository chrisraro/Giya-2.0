// The word a consumer types to delete their account, and the one rule for
// comparing it.
//
// A plain module, for the reason src/features/identity/consents.ts is one: the
// form (a client component) and the service (`server-only`) both need it, a
// `"use server"` file may only export async functions, and two copies of a
// comparison are two rules that drift. The server check is the control; the
// form's is a courtesy that keeps the button disabled until it would succeed.

export const DELETE_CONFIRMATION_WORD = "DELETE";

/** Case and surrounding spaces are forgiven; a phone keyboard adds both. */
export function isDeleteConfirmation(value: string): boolean {
  return value.trim().toUpperCase() === DELETE_CONFIRMATION_WORD;
}
