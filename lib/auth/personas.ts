/** The demo roles. The owner role (lib/auth/owner.ts) is not a demo role and is never offered to sign in. */
export const ROLES = ["author", "reviewer", "legal", "clinical", "advocate", "member", "admin"] as const;
export type DemoRole = (typeof ROLES)[number];
/** Every role a session can have: a demo role, or "owner", which holds every permission (lib/auth/permissions.ts). */
export type Role = DemoRole | "owner";

export type Persona = {
  id: string;
  username: string;
  name: string;
  role: Role;
  /** Where the persona lands after sign in. */
  home: string;
};

/** Demo personas from spec section 6. All people are made up. */
export const PERSONAS: readonly Persona[] = [
  { id: "priya", username: "priya.author", name: "Priya Shah", role: "author", home: "/studio/sources" },
  { id: "marcus", username: "marcus.reviewer", name: "Marcus Reed", role: "reviewer", home: "/studio/review" },
  { id: "dana", username: "dana.legal", name: "Dana Ortiz", role: "legal", home: "/studio/review" },
  { id: "lena", username: "lena.clinical", name: "Dr. Lena Park", role: "clinical", home: "/studio/review" },
  { id: "sam", username: "sam.advocate", name: "Sam Patel", role: "advocate", home: "/advocate" },
  { id: "alex", username: "alex.member", name: "Alex Kim", role: "member", home: "/chat" },
  { id: "jordan", username: "jordan.admin", name: "Jordan Wu", role: "admin", home: "/platform/overview" },
];

/**
 * The owner's own persona (owner decision 2026-12-01): a distinct person with the id "owner", so the owner's actions
 * and Jordan's are never confused, and the two person rules treat them as different people. Never listed with the
 * demo users, and its username can never be typed to sign in (personaByUsername looks at demo users only). Reached
 * only through the owner sign in, and a session for it is valid only while it is a valid owner session
 * (lib/auth/session.ts). Shows as "Owner", never the owner's id or email.
 */
export const OWNER_PERSONA: Persona = { id: "owner", username: "", name: "Owner", role: "owner", home: "/platform/overview" };

/** A demo persona or the owner persona. */
export function personaById(id: string): Persona | undefined {
  if (id === OWNER_PERSONA.id) return OWNER_PERSONA;
  return PERSONAS.find((p) => p.id === id);
}

/** Demo personas only: what a visitor may choose on the sign in page or switch to in the tour. */
export function demoPersonaById(id: string): Persona | undefined {
  return PERSONAS.find((p) => p.id === id);
}

/** Matches a typed username, ignoring case and surrounding spaces. */
export function personaByUsername(username: string): Persona | undefined {
  const wanted = username.trim().toLowerCase();
  return PERSONAS.find((p) => p.username === wanted);
}
