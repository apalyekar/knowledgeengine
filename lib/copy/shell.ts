/**
 * User facing strings for the app shell, sign in and public pages.
 * Rule: sentence case, action first, never a hyphen, en dash or em dash.
 */
import type { Role } from "@/lib/auth/personas";
import { formatCount } from "@/lib/format";

export const PRODUCT_NAME = "Knowledge Engine";

export const ROLE_LABELS: Record<Role, string> = {
  author: "Knowledge Author",
  reviewer: "Knowledge Reviewer",
  legal: "Legal and Compliance Approver",
  clinical: "Clinical Approver",
  advocate: "Advocate",
  member: "Member",
  admin: "Platform Admin",
  owner: "Owner",
};

export const HEADER = {
  home: "Knowledge Engine home",
  searchLabel: "Search knowledge",
  searchPlaceholder: "Search knowledge",
  demoBadge: "Demo data only",
  demoBadgeTooltip: "Every person, document and answer in this demo is made up.",
  tour: "Tour",
  help: "Help",
  helpMenu: "Open help menu",
  apiDocs: "API docs",
  aboutDemo: "About this demo",
  personaMenu: "Open account menu",
  signedInAs: "Signed in as",
  switchUser: "Switch user",
  signOut: "Sign out",
  signingOut: "Signing out",
};

export const NAV = {
  label: "Main",
  groups: {
    studio: "Studio",
    channels: "Channels",
    platform: "Platform",
  },
  items: {
    ingest: "Upload documents",
    sources: "Documents",
    review: "Approvals",
    drift: "Document changes",
    gaps: "Unanswered questions",
    library: "Knowledge library",
    graph: "Knowledge Graph",
    advocate: "Advocate",
    chat: "Member chat",
    overview: "Overview",
    traces: "Traces",
    api: "API",
    riskPolicy: "Risk policy",
    handoffs: "Handoffs",
    audit: "Audit",
    settings: "Settings",
    visitors: "Visitors",
  },
  collapse: "Collapse navigation",
  expand: "Expand navigation",
};

export const FOOTER = {
  notice: "Knowledge Engine prototype. All people and data are made up.",
  linksLabel: "Footer",
  about: "About this demo",
  apiDocs: "API docs",
  accessibility: "Accessibility",
  privacy: "Privacy note",
  defaultEnvironment: "local",
};

export const BREADCRUMB_LABEL = "Breadcrumb";

/** Page controls under every long list. */
export const PAGING = {
  label: (list: string) => `${list}, pages`,
  previous: "Previous",
  next: "Next",
  previousPage: "Previous page",
  nextPage: "Next page",
  page: (n: number) => `Page ${formatCount(n)}`,
  status: (page: number, pages: number, from: number, to: number, total: number) =>
    `Page ${formatCount(page)} of ${formatCount(pages)}, showing ${formatCount(from)} to ${formatCount(to)} of ${formatCount(total)}`,
};

export const STATUS_LABELS = {
  success: "Published",
  info: "In review",
  warning: "Needs attention",
  danger: "Stopped",
  legal: "Legal",
  clinical: "Clinical",
  stale: "Stale",
  draft: "Draft",
} as const;

export const SIGN_IN = {
  pageTitle: "Sign in",
  heading: "Sign in to Knowledge Engine",
  subheading: "Sign in with your company account",
  usernameLabel: "Username",
  usernameHelp: "Type a username, for example priya.author, or open the list to choose a demo user.",
  showUsers: "Show demo users",
  usersListLabel: "Demo users",
  userOption: (name: string, role: string) => `${name}, ${role}`,
  noMatches: "No demo user matches. Open the list to see all of them.",
  matchCount: (n: number) => (n === 1 ? "1 demo user matches." : `${n} demo users match.`),
  continue: "Continue",
  orChoose: "Or choose a demo user",
  chooseHint: "Each demo user has a different role and sees different screens.",
  continueAs: "Continue as",
  notice: "Demo only. All people and data are made up.",
  passwordLabel: "Demo password",
  passwordHelp: "Use the password shared with you for this demo.",
  devNoPassword: "Development mode. No password needed.",
  quickNeedsPassword: (name: string) => `Enter the demo password, then select Continue to sign in as ${name}.`,
  errors: {
    unknown: "Enter a demo username, or choose a demo user below.",
    expired: "Your session ended. Sign in again to continue.",
    origin: "Sign in from the Knowledge Engine sign in page.",
    credentials: "Check the username and the demo password, then try again.",
    rate: "Please wait a minute, then try again. There were too many tries from this connection.",
  },
};

export const SESSION_ERRORS = {
  signInAgain: "Please sign in again.",
  badRequest: "Choose a demo user to sign in.",
  unknownUser: "Enter a demo username, or choose a demo user.",
  wrongOrigin: "Sign in from the Knowledge Engine sign in page.",
  badCredentials: "Check the username and the demo password, then try again.",
  tooManyTries: "Please wait a minute, then try again. There were too many tries from this connection.",
};

export const SKIP_TO_CONTENT = "Skip to main content";

export const PUBLIC_PAGES = {
  backToSignIn: "Back to sign in",
  about: {
    title: "About this demo",
    description: "What Knowledge Engine shows and how to explore it.",
    sections: [
      {
        heading: "What it is",
        text: "Knowledge Engine is a working prototype of a governed knowledge platform. Authors turn source documents into reviewed knowledge units, approvers sign off on sensitive wording, and channels such as an advocate workspace and a member chat answer questions only from published, cited units.",
      },
      {
        heading: "How to explore",
        text: "Sign in as any demo user. Each user has a different role, so the navigation shows only the screens that role can use. Use Switch user in the account menu to follow a document from upload to a published answer.",
      },
      {
        heading: "What is made up",
        text: "Every person, document, plan detail and answer in this demo is made up. Do not enter real personal or health information.",
      },
    ],
  },
  privacy: {
    title: "Privacy note",
    description: "How this demo handles what you type and upload.",
    sections: [
      {
        heading: "Use made up content only",
        text: "All people and data in this demo are made up. Please do not type or upload real records or personal information. Personal information in uploads is masked automatically, but masking is a safeguard, not a reason to use real data.",
      },
      {
        heading: "Where your input goes",
        text: "Questions and documents are processed by Google Cloud AI services. Embeddings, personal information masking and security screening run in Google Cloud's Iowa region in the United States. Answer generation and the ranking and grounding checks run through Google's global endpoints, so those requests may be served from other regions.",
      },
      {
        heading: "What is stored",
        text: "Your demo workspace, including uploads, answers and the audit log, is stored in Google Cloud for this prototype. Workspaces idle for 7 days are deleted the next time routine cleanup runs, and an admin can reset a workspace at any time. Uploaded files are deleted automatically about 30 days after upload, and usually sooner when their workspace is reset or deleted.",
      },
      {
        heading: "Cookies",
        text: "The demo sets a session cookie that remembers which demo user you chose, for up to 8 hours, and a workspace cookie that keeps your demo data separate from other visitors.",
      },
    ],
  },
  accessibility: {
    title: "Accessibility",
    description: "How Knowledge Engine aims to work for everyone.",
    sections: [
      {
        heading: "Our target",
        text: "Knowledge Engine aims to meet the basics of WCAG 2.1 level AA: every action works with a keyboard, focus is always visible, form fields have labels, text meets contrast requirements and status is never shown by color alone.",
      },
      {
        heading: "Known limits",
        text: "This is a prototype and has not had a formal accessibility audit. The member chat is designed to work at phone width; the studio screens are designed for desktop and tablet.",
      },
    ],
  },
};

/** Reset demo and Skip to published. */
export const WORKSPACE_COPY = {
  reloading: "Refresh the page in a moment. The demo is already reloading.",
};
