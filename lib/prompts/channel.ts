/** Version ids are recorded on traces. Change the id whenever the wording changes. */
export const CHANNEL_PROMPT_VERSION = "channel.v4";

export type ChannelConfig = {
  channel: "advocate" | "member" | "external";
  maxWords: number;
  includeScripts: boolean;
  includeTask: boolean;
  readingLevel?: "plain";
};

/** Channel defaults (spec 7.11, 7.12): advocates 200 words, members 120 words in plain language. */
export const DEFAULT_CHANNELS: Record<ChannelConfig["channel"], ChannelConfig> = {
  advocate: { channel: "advocate", maxWords: 200, includeScripts: true, includeTask: true },
  // Members see no internal steps (spec 7.12): guided tasks are staff procedures.
  member: { channel: "member", maxWords: 120, includeScripts: true, includeTask: false, readingLevel: "plain" },
  external: { channel: "external", maxWords: 200, includeScripts: true, includeTask: true },
};

const MIN_WORDS = 20;
const MAX_WORDS = 300;

/** The channel defaults with any caller options applied. Word limits are kept within 20 to 300. */
export function resolveChannelConfig(channel: ChannelConfig["channel"], options: Partial<ChannelConfig> = {}): ChannelConfig {
  const base = DEFAULT_CHANNELS[channel];
  const words = options.maxWords ?? base.maxWords;
  const config: ChannelConfig = {
    channel,
    maxWords: Math.min(MAX_WORDS, Math.max(MIN_WORDS, Math.round(Number.isFinite(words) ? words : base.maxWords))),
    includeScripts: options.includeScripts ?? base.includeScripts,
    includeTask: options.includeTask ?? base.includeTask,
  };
  const readingLevel = options.readingLevel ?? base.readingLevel;
  if (readingLevel) config.readingLevel = readingLevel;
  return config;
}

const AUDIENCE: Record<ChannelConfig["channel"], string> = {
  advocate: "a contact centre advocate who is helping a member on a call. Be direct and practical, and mention the guided task when one fits.",
  member:
    "a member of the plan, writing in chat. Be short and friendly, and speak to the member as you. Units of kind task are staff procedures: never tell the member to do a staff step and never ask the member for details. Instead tell the member what to have ready (the task's Have ready lines) and what the steps say happens, in the unit's own words, for example \"To refill, have your member ID, printed on your plan card, and the Rx number printed on your prescription label.\" Do not add steps, places, times or promises that the units do not state.",
  external: "a partner system that shows the answer to a member. Be neutral and clear.",
};

/** Part 3 of the answer prompt (spec 7.11a): audience, tone, reading level, length, language, scripts and tasks. */
export function channelProfile(config: ChannelConfig, language: "en" | "es"): string {
  const lines = [
    `Channel profile ${CHANNEL_PROMPT_VERSION}.`,
    `Audience: ${AUDIENCE[config.channel]}`,
    config.readingLevel === "plain"
      ? "Reading level: plain language, around a 6th to 8th grade level. Short sentences and everyday words."
      : "Reading level: clear professional language.",
    `Length: at most ${config.maxWords} words in answer.`,
    "Every sentence in answer must state something the units say. No greetings, sign offs, offers of help or other filler: each one is checked against the units and an unsupported sentence withholds the answer.",
    `Language: write answer in ${language === "es" ? "Spanish" : "English"}.`,
    config.includeScripts ? "Scripts: you may select script ids in scriptIds." : "Scripts: leave scriptIds empty.",
    "Citations: when a unit of kind article fits the question, cite that article. A guided task can support the answer, but it never replaces the article in citations.",
    config.includeTask ? "Tasks: you may select one guided task id in taskId." : "Tasks: leave taskId empty.",
  ];
  return lines.join("\n");
}
