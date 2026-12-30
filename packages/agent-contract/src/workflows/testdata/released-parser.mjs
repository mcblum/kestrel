// The definition parser as it was released in 0.6.0-beta.1, the last release before format 2, bundled unchanged so a test
// can run it (workflow-format.test.ts). It is evidence, not code: never edit it, and never use it outside that test.
// Made from that release's packages/agent-contract with
//   esbuild entry.ts --bundle --format=esm --platform=neutral --external:rrule --main-fields=module,main
// where entry.ts is: export { parseWorkflow, workflowText, STORED } from './src/workflows/workflow.ts';
// ../core/text-memo.ts
function memoByText(make, options) {
  let newer = /* @__PURE__ */ new Map();
  let older = /* @__PURE__ */ new Map();
  let held = 0;
  return (text2) => {
    if (text2.length < (options.from ?? 0) || text2.length > options.chars) return make(text2);
    const known = newer.has(text2) ? newer : older.has(text2) ? older : null;
    const value = known ? known.get(text2) : make(text2);
    if (known === newer || !known && options.keep && !options.keep(value)) return value;
    if (held + text2.length > options.chars) {
      older = newer;
      newer = /* @__PURE__ */ new Map();
      held = 0;
    }
    newer.set(text2, value);
    held += text2.length;
    return value;
  };
}
function deepFrozen(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const part of Object.values(value)) deepFrozen(part);
  return value;
}

// ../computers/account-computers.ts
var plain = (name) => name.trim().toLowerCase();
var isComputerRef = (ref, id, names) => ref === id || names.some((name) => plain(name) === plain(ref));
function computersMeant(ref, computers) {
  const exact = computers.filter((c) => c.id === ref);
  return exact.length > 0 ? exact : computers.filter((c) => isComputerRef(ref, c.id, [c.name]));
}
var surelyMeant = (ref, account) => computersMeant(ref, account.computers).filter((c) => account.state === "read" || c.id === ref || c.id === account.here);
var LABELLED = /^.*\(([^()\s]+)\)$/;
var UNKNOWN_COMPUTER = "unknown computer";
function computerIdOf(given, account, kept = []) {
  const ref = given.trim();
  if (account.computers.some((c) => c.id === ref)) return { id: ref };
  const meant = surelyMeant(ref, account);
  if (meant.length === 1) return { id: meant[0].id };
  const inside = LABELLED.exec(ref)?.[1];
  if (inside && (kept.includes(inside) || account.computers.some((c) => c.id === inside))) return { id: inside };
  if (kept.includes(ref) || account.state === "none") return { id: ref };
  if (account.state === "unread") return { problem: `This computer has not read your account's computers yet, so it cannot tell which one "${ref}" is. Try again once Kestrel Connect is connected.` };
  if (meant.length > 1) return { problem: `More than one computer has that name ("${ref}"). Rename one of them, or write the one you mean as ${meant.map((c) => computerLabel(c.id, account)).join(" or ")}.` };
  return { problem: `${LOOKS_LIKE_ID.test(ref) ? "That computer is not in your account." : `There is no computer "${ref}" in your account.`} The computers are: ${account.computers.map((c) => computerLabel(c.id, account)).join(", ")}.` };
}
var LOOKS_LIKE_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?=\w*\d)\w{20,})$/i;
function computerLabel(ref, account) {
  const known = account.computers.find((c) => c.id === ref);
  if (!known) return LOOKS_LIKE_ID.test(ref) ? `${UNKNOWN_COMPUTER} (${ref})` : ref;
  const meant = surelyMeant(known.name, account);
  return meant.length === 1 && meant[0].id === ref ? known.name : `${known.name} (${ref})`;
}

// ../connect/setup-values.ts
var VALUE_MAX = 16 * 1024;

// ../connect/setup-record.ts
var KEY_SHAPES = [
  { name: "a GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: "a GitLab token", pattern: /\b(?:glpat|gloas|glrt|glptt|gldt)-[A-Za-z0-9_-]{16,}/ },
  { name: "an API key", pattern: /\b(?:sk|rk|pk)[-_](?:live_|test_|proj-|ant-)?[A-Za-z0-9_-]{20,}/ },
  { name: "a Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}|\bxapp-[A-Za-z0-9-]{10,}/ },
  { name: "an AWS key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "a Google key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b|\bya29\.[0-9A-Za-z_-]{20,}/ },
  { name: "a package registry token", pattern: /\b(?:npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{30,}|hf_[A-Za-z0-9]{30,}|shp(?:at|ss|ca)_[a-f0-9]{32})/ },
  { name: "a JSON web token", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { name: "a private key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/ },
  { name: "a bearer token", pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/ },
  // `token = "…"`, `api_key: …`: a value given to a name that says it is one. A placeholder (<…>, ${…}, $X) is not.
  { name: "a secret given a value", pattern: /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd)\b["']?\s*[:=]\s*["']?(?![<${]|process\.env)[^\s"',;]{8,}/i }
];
var PLACEHOLDER = /example|x{4,}|your[_-]?(?:api|key|token|secret|pass)|placeholder|dummy|redacted|\*{3,}|<[^>]*>/i;
var EVERY_MATCH = KEY_SHAPES.map(({ name, pattern }) => ({ name, pattern, all: new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`) }));
function scannedForKey(text2) {
  for (const { name, pattern, all } of EVERY_MATCH) {
    if (!pattern.test(text2)) continue;
    for (const match of text2.matchAll(all)) if (!PLACEHOLDER.test(match[0])) return name;
  }
  return null;
}
var keyShapeIn = memoByText(scannedForKey, { chars: 16e6, from: 200, keep: (shape) => shape === null });

// ../sessions/attachments.ts
var ATTACHMENT_MAX_FILE_BYTES = 20 * 1024 * 1024;
var ATTACHMENT_MAX_MESSAGE_BYTES = 50 * 1024 * 1024;

// ../projects/project-files.ts
var PROJECT_FILES_MAX = 200 * 1024 * 1024;
var PROJECT_FILE_NAME_MAX = 120;
var WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
function fileNameProblem(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "The file needs a name.";
  if (/[/\\]/.test(raw)) return `\u201C${raw}\u201D has a folder in its name; add the file itself.`;
  if (raw.trim() === "." || raw.trim() === "..") return "That is not a file name.";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "A file name cannot have control characters in it.";
  if (raw.startsWith(".")) return `\u201C${raw}\u201D starts with a dot, which hides it; rename it first.`;
  if (raw.includes(":")) return `\u201C${raw}\u201D has a colon in it, which Windows and macOS do not allow in a file name; rename it first.`;
  if (/[. ]$/.test(raw)) return `\u201C${raw}\u201D ends with a dot or a space, which Windows drops; rename it first.`;
  if (WINDOWS_DEVICE.test(raw.split(".")[0])) return `\u201C${raw}\u201D is a name Windows keeps for a device; rename it first.`;
  if (raw.length > PROJECT_FILE_NAME_MAX) return `That file name is ${raw.length} characters; it can be at most ${PROJECT_FILE_NAME_MAX}.`;
  return null;
}
var fileNameKey = (name) => name.normalize("NFC").toLowerCase();

// ../projects/project-material-record.ts
var holdsKey = (text2) => keyShapeIn(text2) !== null;

// workflow-chain.ts
var CHAIN_DEPTH_MAX = 3;

// ../factories/factory-ids.ts
var NEST_ID = "nest";
var NEST_NAME = "The Nest";
var NEST_REFUSAL = `${NEST_NAME} is built into Kestrel: it cannot be changed or deleted, and it has no agents, workflows, projects or foreman of your own. Make a factory of your own for those.`;

// ../sessions/request-receipts.ts
var REQUEST_ARRIVAL_KEPT_MS = 2 * 24 * 60 * 60 * 1e3;

// ../factories/factory-requests.ts
var REQUESTS_PER_RUN = 5;
var SESSION_REQUEST_WAIT_MS = 24 * 60 * 60 * 1e3;
var NEST_TAKES_NO_REQUESTS = "The Nest takes no requests: nothing arrives there. Ask one of your own factories.";
var OWN_FACTORY_REFUSAL = "That is this run's own factory: start one of its workflows with a workflow stage instead.";
var notAFactoryRefusal = (named, others) => others.length > 0 ? `There is no other factory "${named}". The account's other factories are: ${others.join(", ")}.` : `There is no other factory "${named}": the account has no other factory to ask.`;
var projectNotThereRefusal = (project, factoryName) => `${project} is not a project of the factory "${factoryName}".`;

// ../agents/plan-usage.ts
var NEARLY_USED = 80;

// ../agents/who-does-what.ts
var ROLES = ["design", "build", "review"];
var ROLE_LABEL = { design: "Design", build: "Build", review: "Review" };
var ROLE_HELP = {
  design: "Visual work: layout, styling, a component\u2019s look",
  build: "Implementation: wiring a design in, logic, tests",
  review: "Reviewing another agent\u2019s work before a pull request"
};
var NEARLY_USED_PERCENT = NEARLY_USED;
var USAGE_BALANCE_LABEL = { even: "Keep usage even", near: `Switch at ${NEARLY_USED_PERCENT}% used`, spent: "Use one up first" };
var USAGE_BALANCE_DETAIL = {
  even: "Work always goes to the agent with the most of its plan left.",
  near: `Work stays on the first choice until ${NEARLY_USED_PERCENT}% of its plan is used, then goes to the agent with the most left.`,
  spent: "Work stays on the first choice until its plan is used up, then goes to the agent with the most left."
};
var ORCHESTRATE_LABEL = "Orchestrate";
var ORCHESTRATE_HELP = "Leading the work: splitting a task, handing parts to Design and Build, and putting the results together";
var ROW_LABEL = { orchestrate: ORCHESTRATE_LABEL, ...ROLE_LABEL };
var ROW_HELP = { orchestrate: ORCHESTRATE_HELP, ...ROLE_HELP };

// ../core/roles.ts
var BUILT_IN_ROLES = [
  ...ROLES.map((r) => ({ id: r, name: ROLE_LABEL[r], kind: r, about: ROLE_HELP[r] })),
  { id: "orchestrator", name: "Orchestrator", kind: "build", about: "Coordinate work and start new project sessions" }
];
var fold = (s) => s.trim().toLowerCase();
function roleNamed(name, roles = BUILT_IN_ROLES) {
  if (!name) return null;
  const wanted = fold(name);
  return roles.find((r) => r.id === name) ?? roles.find((r) => fold(r.id) === wanted || fold(r.name) === wanted) ?? null;
}

// job-schedule.ts
import * as rrule from "rrule";
var RRule2 = rrule.RRule ?? Reflect.get(rrule, "default").RRule;
var MINUTE = 6e4;
var HOUR = 60 * MINUTE;
var DAY = 24 * HOUR;
var JOB_MIN_INTERVAL_MINUTES = 15;
var formatters = /* @__PURE__ */ new Map();
function formatter(zone) {
  const existing = formatters.get(zone);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  if (formatters.size >= 100) formatters.clear();
  formatters.set(zone, created);
  return created;
}
function localMinute(at, zone) {
  const parts = Object.fromEntries(formatter(zone).formatToParts(at).map(({ type, value }) => [type, value]));
  const date = /* @__PURE__ */ new Date(0);
  date.setUTCFullYear(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  date.setUTCHours(Number(parts.hour), Number(parts.minute));
  return +date;
}
var frequencies = { MINUTELY: "minute", HOURLY: "hour", DAILY: "day", WEEKLY: "week", MONTHLY: "month" };
var integerList = /^-?\d+(?:,-?\d+)*$/;
var keys = ["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYHOUR", "BYMINUTE"];
var floorReason = "Leave at least 15 minutes between runs.";
var numbers = (value, fallback) => value ? value.split(",").map(Number) : fallback;
var partsOf = (rule) => Object.fromEntries(rule.split(";").map((part) => part.split("=")));
var floating = (schedule) => /* @__PURE__ */ new Date(`${schedule.from}:00Z`);
function recurrence(schedule, near) {
  const options = RRule2.parseString(schedule.rule);
  const start = floating(schedule);
  const unit = options.freq === RRule2.MINUTELY ? MINUTE : options.freq === RRule2.HOURLY ? HOUR : 0;
  const period = unit * (options.interval ?? 1);
  const shift = near !== void 0 && period ? Math.max(0, Math.floor((near - +start) / period) - 1) * period : 0;
  return new RRule2({ ...options, dtstart: new Date(+start + shift), bysecond: [0] }, true);
}
var gcd = (a, b) => b ? gcd(b, a % b) : a;
var zoneJumps = /* @__PURE__ */ new Map();
function forwardJumps(zone, year) {
  const key = JSON.stringify([zone, year]);
  const known = zoneJumps.get(key);
  if (known) return known;
  const jumps = /* @__PURE__ */ new Set([0]);
  let previous;
  for (let month = 0; month <= 96; month++) {
    const at = Date.UTC(year, month, 1);
    const offset = (localMinute(at, zone) - at) / MINUTE;
    if (previous !== void 0 && offset > previous) jumps.add(offset - previous);
    previous = offset;
  }
  const values = [...jumps];
  if (zoneJumps.size >= 100) zoneJumps.clear();
  zoneJumps.set(key, values);
  return values;
}
function intervalProblem(parts, start, zone) {
  const interval = Number(parts.INTERVAL ?? 1);
  const hours = numbers(parts.BYHOUR, Array.from({ length: 24 }, (_, i) => i));
  const jumps = forwardJumps(zone, start.getUTCFullYear());
  const minutely = parts.FREQ === "MINUTELY";
  const minutes = numbers(parts.BYMINUTE, minutely ? Array.from({ length: 60 }, (_, i) => i) : [start.getUTCMinutes()]);
  const period = parts.FREQ === "MINUTELY" ? interval : parts.FREQ === "HOURLY" ? interval * 60 : 1440;
  const cycle = gcd(period, 1440);
  const anchor = start.getUTCHours() * 60 + (parts.FREQ === "HOURLY" ? 0 : start.getUTCMinutes());
  const allowedHours = parts.BYHOUR || minutely || parts.FREQ === "HOURLY" ? hours : [start.getUTCHours()];
  const slots = allowedHours.flatMap((hour) => minutes.map((minute) => hour * 60 + minute)).filter(
    (slot) => parts.FREQ === "MINUTELY" ? (slot - anchor) % cycle === 0 : parts.FREQ !== "HOURLY" || (slot - slot % 60 - anchor) % cycle === 0
  );
  const sorted = [...new Set(slots)].sort((a, b) => a - b);
  if (!sorted.length) return "The rule has no matching times.";
  const allowed = new Set(sorted);
  for (const jump of jumps) {
    for (const slot of sorted) {
      for (let gap = jump + 1; gap < jump + JOB_MIN_INTERVAL_MINUTES; gap++) {
        const next = slot + gap;
        if (!allowed.has(next % 1440)) continue;
        if (minutely && gap % interval !== 0) continue;
        if (parts.FREQ === "HOURLY" && (Math.floor(next / 60) - Math.floor(slot / 60)) % interval !== 0) continue;
        if (next >= 1440 && (parts.FREQ === "DAILY" && interval > 1 || parts.FREQ === "WEEKLY" && !parts.BYDAY?.includes(",") || parts.FREQ === "MONTHLY" && !parts.BYDAY && !parts.BYMONTHDAY?.includes(","))) continue;
        return floorReason;
      }
    }
  }
  return null;
}
var problems = /* @__PURE__ */ new Map();
function scheduleProblem(value) {
  const schedule = value;
  if (typeof schedule?.rule !== "string" || schedule.rule.length > 1024) return "Enter a recurrence rule.";
  if (typeof schedule.from !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(schedule.from) || +schedule.from.slice(0, 4) < 100 || +schedule.from.slice(0, 4) > 9800) return "Enter a start date and time.";
  const start = floating(schedule);
  if (!Number.isFinite(+start) || start.toISOString().slice(0, 16) !== schedule.from) return "Enter a valid start date and time.";
  try {
    if (typeof schedule.zone !== "string" || !schedule.zone || /^[+-]/.test(schedule.zone)) return "Choose a named time zone.";
    formatter(schedule.zone);
  } catch {
    return "Choose a recognized time zone.";
  }
  if (schedule.said !== void 0 && (typeof schedule.said !== "string" || schedule.said.length > 1e3)) return "Use at most 1,000 characters to describe the schedule.";
  const entries = schedule.rule.split(";");
  const parts = partsOf(schedule.rule);
  if (entries.length !== Object.keys(parts).length || entries.some((part) => !/^[A-Z]+=[A-Z0-9,-]+$/.test(part)) || Object.keys(parts).some((key2) => !keys.includes(key2))) return "Use each supported recurrence field at most once.";
  if (!Object.hasOwn(frequencies, parts.FREQ)) return "Choose a minute, hour, day, week, or month frequency.";
  if (parts.INTERVAL && (!/^\d+$/.test(parts.INTERVAL) || +parts.INTERVAL < 1 || +parts.INTERVAL > 1e3)) {
    return "Choose a whole interval from 1 to 1,000.";
  }
  for (const [key2, min, max] of [["BYHOUR", 0, 23], ["BYMINUTE", 0, 59], ["BYMONTHDAY", -31, 31]]) {
    const list2 = parts[key2];
    if (list2 && (!integerList.test(list2) || numbers(list2, []).some((n) => n < min || n > max || key2 === "BYMONTHDAY" && !n))) {
      return "Choose valid hours, minutes, and days of the month.";
    }
  }
  if (parts.BYMONTHDAY && parts.FREQ === "WEEKLY") return "Days of the month cannot be used with a weekly frequency.";
  if (parts.BYDAY?.split(",").some((day) => !/^(?:-?[1-5])?(?:MO|TU|WE|TH|FR|SA|SU)$/.test(day) || day.length > 2 && parts.FREQ !== "MONTHLY")) return "Use valid weekdays. Numbered weekdays are for monthly rules.";
  const key = JSON.stringify([schedule.rule, schedule.from, schedule.zone]);
  if (problems.has(key)) return problems.get(key);
  let problem = intervalProblem(parts, start, schedule.zone);
  if (!problem) {
    const rule = recurrence(schedule);
    const first = rule.after(start, true);
    const second = first && rule.after(first);
    if (!second) problem = "Choose a rule that repeats on matching dates.";
  }
  if (problems.size >= 100) problems.clear();
  problems.set(key, problem);
  return problem;
}

// workflow-input.ts
var INPUT_LABEL_MAX = 80;
var HOOK_POINTER_MAX = 200;
var SCHEDULE_TEXT_MAX = 4e3;
var HOOK_HOLDER = /^[A-Za-z0-9_-]{1,200}$/;
var label = (value, where) => {
  if (value === void 0 || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > INPUT_LABEL_MAX) throw new Error(`${where}: a label of at most ${INPUT_LABEL_MAX} characters.`);
  return value.trim();
};
var HEADER = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/;
var POINTER = /^(\/([^~/]|~[01])*)+$/;
var HOOK_ID = /^[A-Za-z0-9_-]{16,64}$/;
function readInput(raw, where) {
  switch (raw.kind) {
    case "session":
    case "slack":
      return { kind: raw.kind };
    case "schedule": {
      const problem = scheduleProblem(raw.schedule);
      if (problem) throw new Error(`${where}.schedule: ${problem}`);
      const s = raw.schedule;
      const text2 = typeof raw.text === "string" ? raw.text.trim() : "";
      if (text2.length > SCHEDULE_TEXT_MAX) throw new Error(`${where}.text: at most ${SCHEDULE_TEXT_MAX} characters.`);
      return { kind: "schedule", schedule: { rule: s.rule, zone: s.zone, from: s.from, ...s.said !== void 0 && { said: s.said } }, text: text2 };
    }
    case "ticket": {
      const source = raw.source === void 0 || raw.source === null ? null : raw.source;
      if (source !== null && source !== "jira" && source !== "linear") throw new Error(`${where}.source: "jira", "linear", or leave it out for every tracker switched on.`);
      const assigned = raw.assigned === true;
      const l = label(raw.label, `${where}.label`);
      if (!assigned && !l) throw new Error(`${where}: say "assigned": true, a "label", or both.`);
      return { kind: "ticket", source, assigned, label: l };
    }
    case "pull-request": {
      const on = raw.on;
      if (on === "label" || on === "failed-pipeline") throw new Error(`${where}.on: ${PULL_REQUEST_NOT_READ[on]}`);
      if (on !== "review-request") throw new Error(`${where}.on: "review-request", a pull request you are asked to review.`);
      return { kind: "pull-request", on, label: null };
    }
    case "hook": {
      const id = raw.id === void 0 || raw.id === null ? null : raw.id;
      if (id !== null && (typeof id !== "string" || !HOOK_ID.test(id))) throw new Error(`${where}.id: a hook's id is made by Kestrel when the hook is created; leave it out.`);
      const signature = raw.signature === void 0 || raw.signature === null || raw.signature === "" ? null : raw.signature;
      if (signature !== null && (typeof signature !== "string" || !HEADER.test(signature))) throw new Error(`${where}.signature: the name of the header the sender signs with, letters, digits and dashes.`);
      const dedupe = raw.dedupe === void 0 || raw.dedupe === null || raw.dedupe === "" ? null : raw.dedupe;
      if (dedupe !== null && (typeof dedupe !== "string" || dedupe.length > HOOK_POINTER_MAX || !POINTER.test(dedupe))) throw new Error(`${where}.dedupe: a JSON pointer into the body, such as "/issue/id".`);
      const heldOn = raw.heldOn === void 0 || raw.heldOn === null ? void 0 : raw.heldOn;
      if (heldOn !== void 0 && (typeof heldOn !== "string" || !HOOK_HOLDER.test(heldOn))) throw new Error(`${where}.heldOn: the computer that holds the hook's secrets, set by Kestrel; leave it out.`);
      return { kind: "hook", id, signature, dedupe, ...heldOn ? { heldOn } : {} };
    }
  }
}
var PULL_REQUEST_NOT_READ = {
  label: `a pull request's label cannot start a workflow: Kestrel does not hold pull requests' labels. Use "review-request".`,
  "failed-pipeline": `a failed pipeline on the base branch cannot start a workflow: Kestrel watches a base branch's pipeline only for Autopilot, after a merge it looks after. Use "review-request", or a hook the pipeline posts to.`
};

// workflow-fields.ts
var FORM_FIELDS_MAX = 12;
var FIELD_VALUES_MAX = 10;
var FIELD_LABEL_MAX = 80;
var FIELD_HELP_MAX = 300;
var FIELD_TEXT_MAX = 2e3;
var FIELD_LINE_MAX = 200;
var FIELD_NUMBER_LIMIT = 1e9;
var FIELD_KINDS = ["choice", "choices", "toggle", "text", "number"];
var FIELD_ID = /^[A-Za-z][\w-]{0,39}$/;
var obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var Problem = class extends Error {
};
var fail = (where, what) => {
  throw new Problem(`${where}: ${what}`);
};
function words(value, where, max, required) {
  if (value !== void 0 && value !== null && typeof value !== "string") fail(where, "write it as text.");
  const t = typeof value === "string" ? value.trim() : "";
  if (required && !t) fail(where, "it is missing.");
  if (t.length > max) fail(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail(where, "it looks like it holds a secret (a key or a token). A workflow never holds one.");
  return t;
}
function readValues(raw, where) {
  if (!Array.isArray(raw) || raw.length < 2) return fail(where, 'list at least two values to choose from, each { "id", "label" }.');
  if (raw.length > FIELD_VALUES_MAX) return fail(where, `at most ${FIELD_VALUES_MAX} values.`);
  const seen = /* @__PURE__ */ new Set();
  return raw.map((v, i) => {
    const at = `${where}[${i}]`;
    const given = obj(v) ? v.id : v;
    if (typeof given === "number") return fail(`${at}.id`, 'write it as text, in quotes ("4.0"): a number loses its zeros.');
    const id = words(given, `${at}.id`, FIELD_LABEL_MAX, true);
    if (/\p{Cc}/u.test(id)) fail(`${at}.id`, "one line of text.");
    if (seen.has(id)) fail(`${at}.id`, `"${id}" is listed twice.`);
    seen.add(id);
    const help = obj(v) ? words(v.help, `${at}.help`, FIELD_HELP_MAX, false) : "";
    return { id, label: words(obj(v) ? v.label ?? id : id, `${at}.label`, FIELD_LABEL_MAX, true), ...help ? { help } : {} };
  });
}
function numberIn(value, where) {
  if (value === void 0 || value === null) return void 0;
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > FIELD_NUMBER_LIMIT) return fail(where, `a number between -${FIELD_NUMBER_LIMIT} and ${FIELD_NUMBER_LIMIT}.`);
  return value;
}
function readField(raw, where) {
  if (!obj(raw)) return fail(where, 'write the field as { "id", "label", "kind" }.');
  if (typeof raw.id !== "string" || !FIELD_ID.test(raw.id)) return fail(`${where}.id`, "a field's id is a letter then up to 39 letters, digits, - or _.");
  const kind = raw.kind;
  if (!FIELD_KINDS.includes(kind)) return fail(`${where}.kind`, `one of ${FIELD_KINDS.join(", ")}.`);
  const field = { id: raw.id, label: words(raw.label ?? raw.id, `${where}.label`, FIELD_LABEL_MAX, true), kind };
  const help = words(raw.help, `${where}.help`, FIELD_HELP_MAX, false);
  if (help) field.help = help;
  if (kind === "choice" || kind === "choices") field.values = readValues(raw.values, `${where}.values`);
  else if (raw.values !== void 0) fail(`${where}.values`, "only a choice or choices field has values.");
  if (kind === "text") {
    if (raw.multiline !== void 0 && typeof raw.multiline !== "boolean") fail(`${where}.multiline`, "write true or false.");
    if (raw.multiline === true) field.multiline = true;
    const ceiling = field.multiline ? FIELD_TEXT_MAX : FIELD_LINE_MAX;
    const max = numberIn(raw.max, `${where}.max`);
    if (max !== void 0 && (!Number.isInteger(max) || max < 1 || max > ceiling)) fail(`${where}.max`, `a whole number from 1 to ${ceiling}.`);
    field.max = max ?? ceiling;
  }
  if (kind === "number") {
    const min = numberIn(raw.min, `${where}.min`);
    const max = numberIn(raw.max, `${where}.max`);
    if (min === void 0 || max === void 0) fail(where, 'a number field says its bounds: "min" and "max".');
    if (min > max) fail(`${where}.min`, 'it is above "max".');
    field.min = min;
    field.max = max;
    if (raw.whole !== void 0 && typeof raw.whole !== "boolean") fail(`${where}.whole`, "write true or false.");
    if (raw.whole === true) field.whole = true;
  }
  if (kind !== "text" && kind !== "number" && (raw.max !== void 0 || raw.min !== void 0)) fail(where, "only a text or number field has bounds.");
  if (raw.required !== void 0 && typeof raw.required !== "boolean") fail(`${where}.required`, "write true or false.");
  if (raw.required === true) field.required = true;
  if (raw.default !== void 0 && raw.default !== null) {
    const problem = valueProblem(field, raw.default);
    if (problem) fail(`${where}.default`, problem);
    field.default = cleanValue(field, raw.default);
  }
  return field;
}
function parseForm(raw, where) {
  try {
    if (!Array.isArray(raw)) return fail(where, 'list the fields: [{ "id", "label", "kind" }, \u2026].');
    if (raw.length === 0) return fail(where, "a form has at least one field; leave it out when there is none.");
    if (raw.length > FORM_FIELDS_MAX) return fail(where, `at most ${FORM_FIELDS_MAX} fields (it has ${raw.length}).`);
    const seen = /* @__PURE__ */ new Set();
    const fields = raw.map((f, i) => {
      const field = readField(f, `${where}[${i}]`);
      if (seen.has(field.id)) fail(`${where}[${i}].id`, `"${field.id}" is the id of another field here.`);
      seen.add(field.id);
      return field;
    });
    return { ok: true, fields };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}
function valueProblem(field, value) {
  switch (field.kind) {
    case "toggle":
      return typeof value === "boolean" ? null : "answer true or false.";
    case "choice":
      return typeof value === "string" && field.values.some((v) => v.id === value) ? null : `one of ${field.values.map((v) => `"${v.id}"`).join(", ")}.`;
    case "choices":
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !field.values.some((x) => x.id === v))) return `a list of some of ${field.values.map((v) => `"${v.id}"`).join(", ")}.`;
      return new Set(value).size === value.length ? null : "a value is listed twice.";
    case "text": {
      if (typeof value !== "string") return "answer with text.";
      const t = value.trim();
      if (t.length > field.max) return `at most ${field.max} characters (it has ${t.length}).`;
      if (!field.multiline && /[\r\n]/.test(t)) return "one line.";
      return holdsKey(t) ? "it looks like it holds a secret (a key or a token), which a run never keeps." : null;
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "answer with a number.";
      if (field.whole && !Number.isInteger(value)) return "a whole number.";
      return value < field.min || value > field.max ? `a number from ${field.min} to ${field.max}.` : null;
  }
}
function cleanValue(field, value) {
  if (field.kind === "text") return value.trim();
  if (field.kind === "choices") return field.values.map((v) => v.id).filter((id) => value.includes(id));
  return value;
}
var isAnswered = (value) => value !== void 0 && value !== null && !(typeof value === "string" && value.trim() === "") && !(Array.isArray(value) && value.length === 0);
var defaultOf = (field) => field.default ?? (field.kind === "toggle" ? false : void 0);
var ANSWER_KEY_MAX = 40;
var ANSWERS_JSON_BYTES_MAX = FORM_FIELDS_MAX * (ANSWER_KEY_MAX + FIELD_TEXT_MAX + 8) * 6;
var ANSWER_NOTE_ROOM = 4e3;
var FORM_ANSWER_BODY_BYTES = ANSWERS_JSON_BYTES_MAX + ANSWER_NOTE_ROOM * 6 + 16 * 1024;
function checkAnswers(fields, raw, who = "The answers", partial = false) {
  if (raw !== void 0 && raw !== null && !obj(raw)) return { ok: false, problem: `${who}: give them as an object, each field's id with its answer.` };
  const given = raw ?? {};
  const answers = {};
  for (const [id, value] of Object.entries(given)) {
    const field = fields.find((f) => f.id === id);
    if (!field) return { ok: false, problem: `${who}: there is no field "${id}".${fields.length ? ` The fields are: ${fields.map((f) => `"${f.id}" (${f.label})`).join(", ")}.` : " There are none."}` };
    if (value === null || value === void 0 || typeof value === "string" && value.trim() === "" && field.kind === "text") continue;
    const problem = valueProblem(field, value);
    if (problem) return { ok: false, problem: `${who}: "${field.label}" (${id}): ${problem}` };
    answers[id] = cleanValue(field, value);
  }
  for (const field of fields) {
    if (isAnswered(answers[field.id])) continue;
    const fallback = defaultOf(field);
    if (fallback !== void 0) answers[field.id] = fallback;
    else delete answers[field.id];
  }
  if (!partial) {
    const missing = unanswered(fields, answers);
    if (missing.length > 0) return { ok: false, problem: `${who}: ${missing.map((f) => `"${f.label}" (${f.id})`).join(", ")} ${missing.length === 1 ? "is" : "are"} required.` };
  }
  return { ok: true, answers };
}
function unanswered(fields, given) {
  return fields.filter((f) => f.required && !isAnswered(given[f.id]) && defaultOf(f) === void 0);
}
function answerWords(field, value) {
  if (!isAnswered(value ?? null)) return "not answered";
  const label2 = (id) => field.values?.find((v) => v.id === id)?.label ?? id;
  if (field.kind === "toggle") return value ? "on" : "off";
  if (field.kind === "choice") return label2(String(value));
  if (field.kind === "choices") return value.map(label2).join(", ");
  return String(value);
}
var STAGE_OUTCOME_FIELDS = [
  { id: "outcome", label: "outcome", kind: "choice", values: [{ id: "done", label: "done" }, { id: "approved", label: "approved" }, { id: "passed", label: "passed" }, { id: "accepted", label: "accepted with failures" }, { id: "failed", label: "failed" }] },
  { id: "sentBack", label: "times sent back", kind: "number", min: 0, max: 1e3, whole: true },
  { id: "failures", label: "failed claims", kind: "number", min: 0, max: 1e3, whole: true },
  { id: "drawings", label: "drawings", kind: "number", min: 0, max: 1e3, whole: true },
  { id: "revisedDrawings", label: "drawings revised", kind: "number", min: 0, max: 1e3, whole: true }
];

// workflow-conditions.ts
var CONDITION_DEPTH_MAX = 4;
var CONDITION_PARTS_MAX = 16;
var COMBINATIONS_MAX = 4096;
var obj2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var CONDITION_TESTS = ["equals", "includes", "on", "answered"];
var Problem2 = class extends Error {
};
var fail2 = (where, what) => {
  throw new Problem2(`${where}: ${what}`);
};
function readTest(raw, where, scope) {
  const ref = raw.field;
  if (typeof ref !== "string" || !ref) return fail2(`${where}.field`, `name the field: an option's id, or a stage's id and its field's ("approve.notes").`);
  const field = scope.get(ref);
  if (!field) return fail2(`${where}.field`, `there is no field "${ref}" here.${scope.size ? ` The fields are: ${[...scope.keys()].join(", ")}.` : " The workflow has none."}`);
  const tests = CONDITION_TESTS.filter((t) => t in raw);
  if (tests.length !== 1) return fail2(where, 'test the field one way: "equals", "includes", "on" or "answered".');
  const test = tests[0];
  const extra = Object.keys(raw).filter((k) => k !== "field" && k !== test);
  if (extra.length > 0) fail2(where, `"${extra[0]}" is not part of a condition.`);
  const value = raw[test];
  if (test === "on") {
    if (field.kind !== "toggle") fail2(`${where}.on`, `"${ref}" is not a toggle: test it with "equals"${field.kind === "choices" ? ' or "includes"' : ""}.`);
    if (typeof value !== "boolean") fail2(`${where}.on`, "write true or false.");
    return { field: ref, on: value };
  }
  if (test === "answered") {
    if (value !== true && value !== false) fail2(`${where}.answered`, "write true or false.");
    if (field.kind === "toggle") fail2(`${where}.answered`, 'a toggle is always on or off: test it with "on".');
    return { field: ref, answered: value };
  }
  if (test === "includes") {
    if (field.kind !== "choices") fail2(`${where}.includes`, `only a choices field includes values; test "${ref}" with "equals".`);
    if (typeof value !== "string" || !field.values.some((v) => v.id === value)) fail2(`${where}.includes`, `one of ${field.values.map((v) => `"${v.id}"`).join(", ")}.`);
    return { field: ref, includes: value };
  }
  if (field.kind === "choices") fail2(`${where}.equals`, `"${ref}" holds several values: test it with "includes".`);
  if (field.kind === "toggle") fail2(`${where}.equals`, `"${ref}" is a toggle: test it with "on".`);
  const problem = valueProblem(field, value);
  if (problem) fail2(`${where}.equals`, problem);
  return { field: ref, equals: typeof value === "string" ? value.trim() : value };
}
function readNode(raw, where, scope, depth, parts) {
  if (!obj2(raw)) return fail2(where, 'write the condition as an object: { "field", "equals" }, { "all": [...] }, { "any": [...] } or { "not": {...} }.');
  if (depth > CONDITION_DEPTH_MAX) return fail2(where, `conditions nest at most ${CONDITION_DEPTH_MAX} deep.`);
  const groups = ["all", "any", "not"].filter((k) => k in raw);
  if (groups.length > 1 || groups.length === 1 && Object.keys(raw).length > 1) return fail2(where, `"${groups[0]}" stands alone in its object.`);
  if (groups.length === 0) {
    parts.n += 1;
    if (parts.n > CONDITION_PARTS_MAX) fail2(where, `at most ${CONDITION_PARTS_MAX} tests in one condition.`);
    return readTest(raw, where, scope);
  }
  const group = groups[0];
  if (group === "not") return { not: readNode(raw.not, `${where}.not`, scope, depth + 1, parts) };
  const list2 = raw[group];
  if (!Array.isArray(list2) || list2.length === 0) return fail2(`${where}.${group}`, "list at least one condition.");
  const read2 = list2.map((c, i) => readNode(c, `${where}.${group}[${i}]`, scope, depth + 1, parts));
  return group === "all" ? { all: read2 } : { any: read2 };
}
function parseCondition(raw, where, scope) {
  try {
    return { ok: true, condition: readNode(raw, where, scope, 1, { n: 0 }) };
  } catch (error) {
    if (error instanceof Problem2) return { ok: false, problem: error.message };
    throw error;
  }
}
function holds(c, answers) {
  if ("all" in c) return c.all.every((x) => holds(x, answers));
  if ("any" in c) return c.any.some((x) => holds(x, answers));
  if ("not" in c) return !holds(c.not, answers);
  const value = answers[c.field];
  if ("on" in c) return value === true === c.on;
  if ("answered" in c) return isAnswered(value ?? null) === c.answered;
  if ("includes" in c) return Array.isArray(value) && value.includes(c.includes);
  return value === c.equals;
}
function refsOf(c) {
  if ("all" in c) return [...new Set(c.all.flatMap(refsOf))];
  if ("any" in c) return [...new Set(c.any.flatMap(refsOf))];
  if ("not" in c) return refsOf(c.not);
  return [c.field];
}
var conditionJson = (c) => JSON.parse(JSON.stringify(c));
function domainOf(field, ref, conditions, always) {
  const named = /* @__PURE__ */ new Set();
  const walk = (c) => {
    if ("all" in c) return c.all.forEach(walk);
    if ("any" in c) return c.any.forEach(walk);
    if ("not" in c) return walk(c.not);
    if (c.field !== ref) return;
    if ("equals" in c) named.add(c.equals);
    if ("includes" in c) named.add(c.includes);
  };
  conditions.forEach(walk);
  const none = always ? [] : [void 0];
  if (field.kind === "toggle") return [true, false];
  if (field.kind === "choice") return [...field.values.map((v) => v.id), ...none];
  if (field.kind === "choices") {
    const ids = field.values.map((v) => v.id);
    const shown = ids.filter((id) => named.has(id));
    const other2 = ids.find((id) => !named.has(id));
    const pool = other2 ? [...shown, other2] : shown;
    const sets = [];
    for (let mask = 0; mask < 1 << pool.length; mask++) sets.push(pool.filter((_, i) => mask & 1 << i));
    return always && field.required ? sets.filter((set) => set.length > 0) : sets;
  }
  const other = field.kind === "number" ? otherNumber(field, named) : "\0other";
  return [...named, ...other === void 0 ? [] : [other], ...none];
}
function otherNumber(field, named) {
  for (let n = field.min; n <= Math.min(field.max, field.min + 1e3); n++) if (!named.has(n)) return n;
  return void 0;
}
function comboWords(combo, scope) {
  const parts = Object.entries(combo).map(([ref, v]) => {
    const field = scope.get(ref);
    if (v === "\0other") return `"${field.label}" answered otherwise`;
    return `"${field.label}" ${v === void 0 ? "not answered" : answerWords(field, v)}`;
  });
  return parts.length ? `with ${parts.join(", ")}` : "always";
}
function strandedDetail(start, stages, scope, always) {
  const conditions = Object.values(stages).flatMap((s) => [...s.only ? [s.only] : [], ...s.to.flatMap((t) => t.if ? [t.if] : [])]);
  if (conditions.length === 0) return null;
  const refs = [...new Set(conditions.flatMap(refsOf))].sort();
  const domains = refs.map((ref) => domainOf(scope.get(ref), ref, conditions, always.has(ref)));
  const count = domains.reduce((n, d) => n * Math.max(1, d.length), 1);
  if (count > COMBINATIONS_MAX) return { path: "conditions", message: `conditions: they depend on ${count} combinations of answers (${refs.join(", ")}), more than the ${COMBINATIONS_MAX} Kestrel checks. Use fewer fields or values in conditions, so every combination can be checked.` };
  const index = refs.map(() => 0);
  for (let n = 0; n < count; n++) {
    const combo = {};
    refs.forEach((ref, i) => combo[ref] = domains[i][index[i]]);
    const problem = comboProblem(start, stages, combo);
    if (problem) return { path: problem.where, message: `${problem.where}: ${comboWords(combo, scope)}, ${problem.what}` };
    for (let i = 0; i < index.length; i++) {
      index[i] += 1;
      if (index[i] < domains[i].length) break;
      index[i] = 0;
    }
  }
  return null;
}
var openWays = (s, combo) => s.to.filter((t) => !t.if || holds(t.if, combo));
var isPass = (t) => t.on !== "fail";
function passThrough(open) {
  return open.find((t) => t.on === "pass") ?? open.find((t) => t.on === void 0) ?? null;
}
function comboProblem(start, stages, combo) {
  const next = /* @__PURE__ */ new Map();
  for (const [id, s] of Object.entries(stages)) {
    const open = openWays(s, combo);
    if (s.only && !holds(s.only, combo)) {
      const way = passThrough(open);
      if (!way) return { where: `stages.${id}.only`, what: "it is left out and has no open way to pass on by." };
      next.set(id, [way.stage]);
      continue;
    }
    if (!open.some(isPass)) return { where: `stages.${id}.to`, what: "none of its ways is open." };
    if (s.picksOwnWay && open.length !== 1) return { where: `stages.${id}.to`, what: `${open.length} of its ways are open, and a gate that picks its own way needs exactly one.` };
    next.set(id, open.map((t) => t.stage));
  }
  const reached = /* @__PURE__ */ new Set([start]);
  const queue = [start];
  while (queue.length) for (const to of next.get(queue.shift()) ?? []) if (to !== "end" && !reached.has(to)) reached.add(to), queue.push(to);
  const ends = /* @__PURE__ */ new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, tos] of next) if (!ends.has(id) && tos.some((t) => t === "end" || ends.has(t))) ends.add(id), grew = true;
  }
  const stuck = [...reached].find((id) => !ends.has(id));
  return stuck ? { where: `stages.${stuck}`, what: "there is no way from this stage to the end." } : null;
}

// workflow-command-input.ts
var COMMAND_INPUT_ENV = {
  json: "KESTREL_ARRIVAL_FILE",
  text: "KESTREL_ARRIVAL_TEXT_FILE",
  run: "KESTREL_RUN_ID",
  workflow: "KESTREL_WORKFLOW",
  factory: "KESTREL_FACTORY",
  factoryId: "KESTREL_FACTORY_ID",
  stage: "KESTREL_STAGE",
  project: "KESTREL_PROJECT",
  executable: "KESTREL_COMMAND",
  executableDir: "KESTREL_COMMAND_BIN",
  storeHost: "KESTREL_STORE_HOST",
  /** The private folder a command stage's artifacts are written into (shared/command-artifacts.ts). */
  artifactsDir: "KESTREL_ARTIFACTS_DIR",
  /**
   * Who `kestrel artifacts` speaks for inside a command stage: a random value the runner makes for that command alone
   * and forgets when it exits, so the server knows the run and stage it is (and a run never changes what it may run).
   */
  commandToken: "KESTREL_COMMAND_TOKEN",
  /** An empty file the command may write its own report into: what the run's report shows instead of its output. */
  report: "KESTREL_REPORT_FILE",
  /** A stage that `requires` a card gate's approval: the approved plan digest and the card revision it was approved on. */
  approvedPlan: "KESTREL_APPROVED_PLAN",
  approvedRevision: "KESTREL_APPROVED_REVISION",
  /** The same, for a composed card: the operation that was approved (only when the card proposed one). */
  approvedOperation: "KESTREL_APPROVED_OPERATION"
};
var env = COMMAND_INPUT_ENV;
var COMMAND_INPUT_HELP = `Read what came in as outside data from ${env.json} (JSON) or ${env.text} (text). Context: ${env.run}, ${env.workflow}, ${env.factory}, ${env.stage}, ${env.project}.`;
var COMMAND_INPUT_WORDS = `${COMMAND_INPUT_HELP} JSON contains text, data (named fields), from ({ kind, name }), arrival ({ id, at } in Unix milliseconds, or null), options (start answers), and answers (keyed by stage). A stage that requires a card's approval also gets ${env.approvedPlan} and ${env.approvedRevision}, and ${env.approvedOperation} when the approved card proposed its operation. Treat file contents as data and never evaluate them as shell code. Write a short report for people to ${env.report} (its first line is the headline); without one the run's report says only whether the command passed and its exit code, and its output is shown apart.`;

// failed-run-days.ts
var FAILED_RUN_DAYS_MIN = 0;
var FAILED_RUN_DAYS_MAX = 90;
var failedRunKeepProblem = (value) => {
  const problem = value === "always" ? null : failedRunDaysProblem(value);
  return problem && `${problem.slice(0, -1)}, or "always" to keep it until somebody removes it.`;
};
function failedRunDaysProblem(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= FAILED_RUN_DAYS_MIN && value <= FAILED_RUN_DAYS_MAX ? null : `Choose a whole number of days from ${FAILED_RUN_DAYS_MIN} to ${FAILED_RUN_DAYS_MAX}.`;
}

// workflow-steps.ts
var TEXT_REFS_MAX = 20;
var TICKET_TITLE_MAX = 256;
var REQUEST_LABEL_MAX = 50;
var REQUEST_NOTES_PER_RUN = 10;
var WAIT_MINUTES_MAX = 30 * 24 * 60;
var STORE_STAGE_FIELDS_MAX = 12;
var FOLLOWUP_TITLE_MAX = 100;
var FOLLOWUP_STEP_ITEMS_MAX = 100;
var FOLLOWUP_ITEM_TEXT_MAX = 500;
var FOLLOWUP_ITEM_CONTEXT_MAX = 1e3;
var CHANNEL_NAME_MAX = 60;
var PAGER_KIND = "pagerduty";
var PAGER_EVENTS = ["trigger", "resolve"];
var PAGER_SEVERITIES = ["critical", "error", "warning", "info"];
var PAGER_DEFAULT_SEVERITY = "error";
var DEDUP_KEY_MAX = 255;
var PAGER_FIELDS = ["event", "severity", "dedupKey"];
var STEP_ACTIONS = ["notify", "propose-ticket-move", "ticket-comment", "create-ticket", "request-comment", "request-label", "wait", "store", "followup"];
var isStepAction = (value) => STEP_ACTIONS.includes(value);
var TICKET_MOVES = ["in-progress", "in-review"];
var CREATE_SOURCES = ["gitlab", "github", "jira", "linear"];
var SHAPES = {
  notify: { keys: ["channel", ...PAGER_FIELDS], text: true },
  "propose-ticket-move": { keys: ["to", "ticket"], text: false },
  "ticket-comment": { keys: ["ticket"], text: true },
  "create-ticket": { keys: ["source", "in", "title"], text: true },
  "request-comment": { keys: [], text: true },
  "request-label": { keys: ["label"], text: false },
  wait: { keys: ["minutes", "until", "zone"], text: false },
  store: { keys: ["collection", "id", "write", "read"], text: false },
  followup: { keys: ["key", "title", "collection"], text: false }
};
var stepSendsPrompt = (action) => isStepAction(action) && SHAPES[action].text;
function stepOf(does) {
  if (typeof does !== "object" || does === null || !("action" in does)) return null;
  return isStepAction(does.action) ? does : null;
}
var obj3 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var FIELD = /^[a-zA-Z0-9_-]{1,64}$/;
var LOCAL_TIME = /^(?:(\d{4})-(\d{2})-(\d{2})T)?(\d{2}):(\d{2})$/;
var StepProblem = class extends Error {
  where;
  constructor(where, what) {
    super(`${where}: ${what}`);
    this.where = where;
  }
};
var fail3 = (where, what) => {
  throw new StepProblem(where, what);
};
function words2(value, where, max, required = true) {
  if (value === void 0 || value === null) return required ? fail3(where, "it is missing.") : void 0;
  if (typeof value !== "string") return fail3(where, "write it as text.");
  const t = value.trim();
  if (required && !t) fail3(where, "it is missing.");
  if (t.length > max) fail3(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail3(where, "it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.");
  return t || void 0;
}
function knownZone(zone) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return zone.length > 0 && zone.length <= 64;
  } catch {
    return false;
  }
}
function readStepParams(action, raw, where, nest = false) {
  const shape = SHAPES[action];
  const extra = Object.keys(raw).find((k) => k !== "action" && !shape.keys.includes(k));
  if (extra) fail3(`${where}.${extra}`, `"${action}" takes ${shape.keys.length ? shape.keys.map((k) => `"${k}"`).join(", ") : "nothing but its prompt"}.`);
  switch (action) {
    case "notify":
      return readNotify(raw, where);
    case "propose-ticket-move": {
      if (!TICKET_MOVES.includes(raw.to)) fail3(`${where}.to`, 'write "in-progress" or "in-review". A workflow never moves a ticket to done.');
      const ticket = words2(raw.ticket, `${where}.ticket`, 300, false);
      return { to: raw.to, ...ticket ? { ticket } : {} };
    }
    case "ticket-comment": {
      const ticket = words2(raw.ticket, `${where}.ticket`, 300, false);
      return ticket ? { ticket } : {};
    }
    case "create-ticket": {
      if (!CREATE_SOURCES.includes(raw.source)) fail3(`${where}.source`, `one of ${CREATE_SOURCES.map((s) => `"${s}"`).join(", ")}.`);
      return { source: raw.source, in: words2(raw.in, `${where}.in`, 300), title: words2(raw.title, `${where}.title`, TICKET_TITLE_MAX) };
    }
    case "request-comment":
      return {};
    case "request-label":
      return { label: words2(raw.label, `${where}.label`, REQUEST_LABEL_MAX) };
    case "wait":
      return readWait(raw, where);
    case "store":
      if (nest) fail3(where, "The Nest has no store: a store stage belongs to a workflow of one of your factories.");
      return readStore(raw, where);
    case "followup":
      if (nest) fail3(where, "The Nest has no store: a followup stage belongs to a workflow of one of your factories.");
      return readFollowup(raw, where);
  }
}
function readFollowup(raw, where) {
  const key = words2(raw.key, `${where}.key`, 64);
  if (!FIELD.test(key)) fail3(`${where}.key`, "a followup key is letters, digits, - or _, the same for every run (no {{ref}}): it says which followup is updated.");
  const title = words2(raw.title, `${where}.title`, FOLLOWUP_TITLE_MAX);
  if (/\{\{|\p{Cc}/u.test(title)) fail3(`${where}.title`, "write the title as one line, the same for every run (no {{ref}}).");
  const collection = words2(raw.collection, `${where}.collection`, 64);
  if (!FIELD.test(collection)) fail3(`${where}.collection`, "a collection name is letters, digits, - or _.");
  return { key, title, collection };
}
function readNotify(raw, where) {
  const channel = words2(raw.channel, `${where}.channel`, CHANNEL_NAME_MAX);
  if (raw.event !== void 0 && !PAGER_EVENTS.includes(raw.event)) fail3(`${where}.event`, 'write "trigger" (the default) or "resolve".');
  if (raw.severity !== void 0 && !PAGER_SEVERITIES.includes(raw.severity)) fail3(`${where}.severity`, `one of ${PAGER_SEVERITIES.map((s) => `"${s}"`).join(", ")} ("${PAGER_DEFAULT_SEVERITY}" when left out).`);
  const dedupKey = words2(raw.dedupKey, `${where}.dedupKey`, DEDUP_KEY_MAX, false);
  if (raw.event === "resolve") {
    if (!dedupKey) fail3(`${where}.dedupKey`, "a resolve names the alert it resolves: write the dedup key its trigger used.");
    if (raw.severity !== void 0) fail3(`${where}.severity`, 'a severity goes with "trigger": a resolve has none.');
  }
  return {
    channel,
    ...raw.event !== void 0 ? { event: raw.event } : {},
    ...raw.severity !== void 0 ? { severity: raw.severity } : {},
    ...dedupKey ? { dedupKey } : {}
  };
}
var pagerFieldsOf = (step) => PAGER_FIELDS.filter((key) => step[key] !== void 0);
var pagerFieldsRefusal = (fields, channel) => `${fields.map((f) => `"${f}"`).join(", ")} ${fields.length === 1 ? "goes" : "go"} only with a PagerDuty channel, and "${channel}" is not one. Leave ${fields.length === 1 ? "it" : "them"} out, or name a PagerDuty channel.`;
function notifyChannelProblem(step, channels) {
  const fields = pagerFieldsOf(step);
  const name = (step.channel ?? "").trim().toLowerCase();
  const kind = name === "kestrel" ? "kestrel" : channels.find((c) => c.name.trim().toLowerCase() === name)?.kind;
  if (fields.length === 0 || kind === void 0 || kind === PAGER_KIND) return null;
  return { field: fields[0], problem: pagerFieldsRefusal(fields, step.channel) };
}
function readWait(raw, where) {
  if (raw.minutes === void 0 === (raw.until === void 0)) fail3(where, 'a wait says "minutes", or "until" with "zone": one of them.');
  if (raw.minutes !== void 0) {
    if (raw.zone !== void 0) fail3(`${where}.zone`, 'a zone goes with "until".');
    if (typeof raw.minutes !== "number" || !Number.isInteger(raw.minutes) || raw.minutes < 1 || raw.minutes > WAIT_MINUTES_MAX) fail3(`${where}.minutes`, `a whole number from 1 to ${WAIT_MINUTES_MAX} (thirty days).`);
    return { minutes: raw.minutes };
  }
  const until = words2(raw.until, `${where}.until`, 16);
  const m = LOCAL_TIME.exec(until);
  if (!m || Number(m[4]) > 23 || Number(m[5]) > 59 || m[1] !== void 0 && (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31)) fail3(`${where}.until`, 'write a local time as "HH:MM" (its next occurrence) or "YYYY-MM-DDTHH:MM".');
  const zone = words2(raw.zone, `${where}.zone`, 64);
  if (!knownZone(zone)) fail3(`${where}.zone`, `"${zone}" is not a time zone this computer knows: name one such as "America/Chicago".`);
  return { until, zone };
}
function readStore(raw, where) {
  const collection = words2(raw.collection, `${where}.collection`, 64);
  if (!FIELD.test(collection)) fail3(`${where}.collection`, "a collection name is letters, digits, - or _.");
  const id = words2(raw.id, `${where}.id`, 300);
  if (!/\{\{/.test(id) && !FIELD.test(id)) fail3(`${where}.id`, "a record id is letters, digits, - or _ (or a {{ref}}).");
  let write;
  if (raw.write !== void 0 && raw.write !== null) {
    if (!obj3(raw.write)) fail3(`${where}.write`, "give the fields to write as an object, each field's name with its text.");
    const entries = Object.entries(raw.write);
    if (entries.length === 0 || entries.length > STORE_STAGE_FIELDS_MAX) fail3(`${where}.write`, `from 1 to ${STORE_STAGE_FIELDS_MAX} fields.`);
    write = {};
    for (const [name, value] of entries) {
      if (!FIELD.test(name)) fail3(`${where}.write.${name}`, "a field name is letters, digits, - or _.");
      write[name] = words2(value, `${where}.write.${name}`, 2e3, false) ?? "";
    }
  }
  let read2;
  if (raw.read !== void 0 && raw.read !== null) {
    if (!Array.isArray(raw.read) || raw.read.length === 0 || raw.read.length > STORE_STAGE_FIELDS_MAX) fail3(`${where}.read`, `list from 1 to ${STORE_STAGE_FIELDS_MAX} field names.`);
    read2 = raw.read.map((name, i) => {
      if (typeof name !== "string" || !/^[A-Za-z][\w-]{0,39}$/.test(name) || name === "summary") fail3(`${where}.read[${i}]`, 'a field name is a letter, then up to 39 letters, digits, - or _ (and not "summary").');
      return name;
    });
    if (new Set(read2).size !== read2.length) fail3(`${where}.read`, "a field is named twice.");
  }
  if (!write && !read2) fail3(where, 'a store stage writes fields ("write"), reads them ("read"), or both.');
  return { collection, id, ...write ? { write } : {}, ...read2 ? { read: read2 } : {} };
}
function stepFields(does) {
  const step = stepOf(does);
  if (!step) return [];
  if (step.action === "create-ticket") return [{ id: "key", label: "Ticket created", kind: "text" }];
  if (step.action === "store") return (step.read ?? []).map((id) => ({ id, label: `Stored ${id}`, kind: "text" }));
  return [];
}
var REF = /\{\{\s*([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)?)\s*\}\}/g;
var RUN_REFS = ["run.id", "run.workflow"];
var ARTIFACT_URL = "artifactUrl";
var refsIn = (text2) => [...text2.matchAll(REF)].map((m) => m[1]);
function textRefsProblem(text2, stages, scope, savers = stages) {
  const refs = refsIn(text2);
  if (refs.length > TEXT_REFS_MAX) return `at most ${TEXT_REFS_MAX} references in one text.`;
  if (text2.replace(REF, "").includes("{{")) return `a reference is written {{name}}: an option's id, "stage.field", "stage.summary", "stage.artifactUrl", "run.id" or "run.workflow".`;
  for (const ref of refs) {
    if (RUN_REFS.includes(ref) || scope.has(ref)) continue;
    const [stage, part] = ref.split(".");
    if (part === "summary" && stage && stages.has(stage)) continue;
    if (part === ARTIFACT_URL && stage && stages.has(stage)) {
      if (savers.has(stage)) continue;
      return `"{{${ref}}}" links to an artifact, and "${stage}" cannot save one. Name a stage an agent, a role or a command carries out.`;
    }
    return `there is nothing called "{{${ref}}}" here. Name an option's id, "stage.field" of a gate's form or a stage's outcome, "stage.summary", "stage.artifactUrl", "run.id" or "run.workflow".`;
  }
  return null;
}
function stepTexts(does, prompt, where) {
  const step = stepOf(does);
  if (!step) return [];
  const out = [];
  if (SHAPES[step.action].text && prompt) out.push({ where: `${where}.prompt`, text: prompt });
  for (const key of ["ticket", "title", "label", "id", "dedupKey"]) if (typeof step[key] === "string") out.push({ where: `${where}.does.${key}`, text: step[key] });
  for (const [name, value] of Object.entries(step.write ?? {})) out.push({ where: `${where}.does.write.${name}`, text: value });
  return out;
}
var STEP_ACTION_WORDS = `Pre-made steps are actions with their parameters beside "action" in does, carried out by Kestrel itself (the stage's prompt is the text sent where a step sends one; a text may use {{ref}}: an option's id, "stage.field" of a gate's form, a stage's "stage.outcome", "stage.summary" for what a stage last said, "stage.artifactUrl" for an https link that opens in Kestrel, for a person signed in to the account, exactly the version of the artifact that stage saved last in this run (the step fails, sending nothing, when it saved none, so never ask the stage for the link in its summary), a created ticket's "stage.key", a stored field read as "stage.field", "run.id" or "run.workflow"): notify, {"action": "notify", "channel": "<a channel set up in Settings \u2192 Notifications \u2192 Account channels, or Kestrel>"}, tells the user (Kestrel\u2019s own notification, Slack, Microsoft Teams, email, PagerDuty or a webhook), and on a PagerDuty channel only it may add "event": "trigger" (the default) or "resolve", "severity": ${PAGER_SEVERITIES.map((s) => `"${s}"`).join(" | ")} ("${PAGER_DEFAULT_SEVERITY}" when left out; not with a resolve) and "dedupKey": "<text, may use {{ref}}>", which says which alert it is, so separate runs about one incident share one alert and a later step or run can resolve it (a resolve needs it; left out, a trigger's alert is the run and stage's own, "kestrel/{{run.id}}/<stage id>"); propose-ticket-move, {"action": "propose-ticket-move", "to": "in-progress" or "in-review", "ticket": "<key; the run's own ticket when left out>"}, ticket-comment, {"action": "ticket-comment", "ticket"?}, and create-ticket, {"action": "create-ticket", "source": "gitlab" | "github" | "jira" | "linear", "in": "<project path, owner/repo, project key or team key>", "title": "<title>"} (its prompt is the description; the key is kept as "stage.key"), each asked on the user's ticket card (Allow, Allow always, Deny, Don't ask again) while the run waits, Deny taking the fail way, never moving a ticket to done, reassigning or editing one; request-comment and request-label, {"action": "request-label", "label": "<label>"}, on the run's own open pull request, at most ${REQUEST_NOTES_PER_RUN} per run; wait, {"action": "wait", "minutes": <1 to ${WAIT_MINUTES_MAX}>} or {"action": "wait", "until": "HH:MM" or "YYYY-MM-DDTHH:MM", "zone": "<time zone>"}, its time not counted, at most thirty days; store, {"action": "store", "collection": "<name>", "id": "<record id>", "write"?: {"<field>": "<text>"}, "read"?: ["<field>"]}, writes the factory's store and reads fields into the run once, as "stage.field" for later conditions and texts; followup, {"action": "followup", "key": "<name>", "title": "<title>", "collection": "<name>"}, keeps one followup (a checklist the user works through) up to date for this factory: the first run with something to list creates it and every later run with the same key updates it, so a recurring run never makes a second one. Each record of the collection is one item: its id is the item's lasting identity, its "text" field what the item says (plain text, at most ${FOLLOWUP_ITEM_TEXT_MAX} characters), and optionally "context" (at most ${FOLLOWUP_ITEM_CONTEXT_MAX}) and "again" (any value that changes only when the thing happened again, such as when it last started). At most ${FOLLOWUP_STEP_ITEMS_MAX} records. Have an earlier stage write the records that hold now and delete the ones that no longer do: a deleted record's item is checked off, and what the user checked, edited, moved or removed stays as they left it until the record comes back or its "again" changes.`;

// command-secrets.ts
var COMMAND_SECRETS_MAX = 16;
var COMMAND_SECRETS_WORDS = `A command stage may carry secrets: { "ENV_NAME": "Vault secret key" }, each filled from Kestrel Vault on the computer that runs it, for the run's project, into that command's environment only; the computer needs access to the secret, and a secret it cannot read stops the stage with the reason.`;
var ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
var RESERVED = /* @__PURE__ */ new Set(["PATH", "HOME", "SHELL", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "PWD", "LANG", "TERM", "NODE_OPTIONS", "IFS", "ENV", "BASH_ENV"]);
var RESERVED_PREFIX = /^(KESTREL_|LD_|DYLD_|LC_)/;
var VAULT_KEY_MAX = 100;
function envNameProblem(name) {
  if (!ENV_NAME.test(name)) return `"${name}" is not an environment variable name: capital letters, digits and _, not starting with a digit, at most 64.`;
  if (RESERVED.has(name) || RESERVED_PREFIX.test(name)) return `"${name}" is used by the command's shell or by Kestrel; name the variable something of its own.`;
  return null;
}
var KEY_SHAPED_NAME = "This Vault secret's key looks like a key or token itself, and a workflow never holds one. Rename the secret in Settings \u2192 Workspace \u2192 Vault to use it here.";
function vaultKeyProblem(key) {
  if (key.length < 1 || key.length > VAULT_KEY_MAX || key.trim() !== key) return `"${key}" is not a Vault secret key: its key as Settings \u2192 Vault shows it, at most ${VAULT_KEY_MAX} characters.`;
  return holdsKey(key) ? KEY_SHAPED_NAME : null;
}

// ../artifacts/artifacts.ts
var ARTIFACT_VERSION_MAX_BYTES = 100 * 1024 * 1024;
var ARTIFACTS_MAX = 2e3;
var ARTIFACT_CHUNK_BYTES = 4 * 1024 * 1024;
var ARTIFACT_NAME_MAX = 200;
var ARTIFACT_FOLDERS_MAX = 3;
var ARTIFACT_DESCRIPTION_MAX = 200;
var ARTIFACT_WORDS_MAX = 200;
var ARTIFACT_REMOVED_KEPT_MS = 30 * 24 * 60 * 60 * 1e3;
var ARTIFACT_EXPIRY_MAX_MS = 10 * 366 * 24 * 60 * 60 * 1e3;
function artifactNameProblem(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "The artifact needs a name, such as reports/week-51.md.";
  const name = raw.trim();
  if (name.includes("\\")) return `\u201C${name}\u201D has a backslash in it; separate folders with /.`;
  if (name.length > ARTIFACT_NAME_MAX) return `That name is ${name.length} characters; an artifact's name can be at most ${ARTIFACT_NAME_MAX}.`;
  const parts = name.split("/");
  if (parts.some((p) => p === "")) return `\u201C${name}\u201D has an empty folder in it; write it as folder/file.md.`;
  if (parts.length - 1 > ARTIFACT_FOLDERS_MAX) return `\u201C${name}\u201D is under ${parts.length - 1} folders; an artifact can be under at most ${ARTIFACT_FOLDERS_MAX}.`;
  for (const part of parts) {
    const problem = fileNameProblem(part);
    if (problem) return problem;
  }
  return null;
}
var artifactNameKey = (name) => name.trim().split("/").map(fileNameKey).join("/");
function artifactSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}
var ARTIFACT_WORDS = {
  tooLarge: (size) => `That file is ${artifactSize(size)}; an artifact version can be at most ${artifactSize(ARTIFACT_VERSION_MAX_BYTES)}. Split it, or keep only what is needed.`,
  full: `The account has ${ARTIFACTS_MAX.toLocaleString("en-US")} artifacts, the most it may have. Ask the user to remove some first.`,
  keyShape: (shape) => `The file looks like it holds a key (${shape}), so it was not kept. Secrets go in Kestrel Vault, which has a policy for who may read them; remove the key and save again.`,
  notFound: (name) => `There is no artifact named \u201C${name}\u201D here. artifact_list names the ones there are.`,
  versionNotFound: (name, given) => `\u201C${name}\u201D has no version ${given} kept. artifact_list says which versions there are.`,
  removeNotYours: (name) => `\u201C${name}\u201D has versions this session did not make, so it is the user's to remove.`,
  heldByRun: (name) => `\u201C${name}\u201D may be run by a workflow, and a run never changes what it may run. Save your work under another name.`,
  heldExpiry: (name) => `\u201C${name}\u201D may be run by a workflow, so only the user sets when it expires. Save it without an expiry.`,
  heldKept: (name, version, inUse) => `Kept as version ${version} of ${name}, but it may be run, so the version in use stays version ${inUse} until the user chooses yours.`,
  readOnly: "This session reads artifacts and does not save or remove them.",
  noAccess: "A review of somebody else's pull request has no artifacts.",
  noScope: (given) => `\u201C${given}\u201D is not a scope this session can reach. Use project, account, factory, or the name of a factory this project is in.`,
  noProject: "This session has no project. Save to the account instead (scope: account).",
  whichFactory: (names) => `This project is in ${names.length} factories (${names.join(", ")}). Name one as the scope.`,
  noFactory: "This session is in no factory. Save to the project or the account instead.",
  factoriesOff: "Factory artifacts are part of Factories, which is switched off. Save to the project or the account instead.",
  emptyPath: "path is empty. Give the path of the file to keep.",
  notAFile: (path) => `${path} is not a file. Save one file at a time.`,
  descriptionLong: `The description can be at most ${ARTIFACT_DESCRIPTION_MAX} characters: one line.`,
  wordsLong: `words can be at most ${ARTIFACT_WORDS_MAX} characters.`,
  cannotOpen: (name) => `\u201C${name}\u201D cannot be opened on this computer: its pieces are missing or do not check out.`,
  removed: (name) => `Removed \u201C${name}\u201D. The user can restore it from Artifacts for 30 days.`,
  nameTaken: (name) => `There is already an artifact named \u201C${name}\u201D there. Choose another name, or rename that one first.`,
  restoreFirst: (name) => `\u201C${name}\u201D is removed. Restore it before renaming it.`,
  restoreBeforeExpiry: (name) => `\u201C${name}\u201D is removed. Restore it before changing when it expires.`,
  purged: (name) => `\u201C${name}\u201D was removed more than 30 days ago, and its files are gone.`,
  restoreTaken: (name) => `Another artifact is named \u201C${name}\u201D there now. Rename that one first, then restore this.`
};

// command-artifacts.ts
var COMMAND_ARTIFACTS_MAX = 16;
var COMMAND_ARTIFACTS_WORDS = `A command stage may carry artifacts: ["triage.sh", "rules.json"], names of the factory's artifacts (at most ${COMMAND_ARTIFACTS_MAX}), each written into a private folder before the command runs, named by KESTREL_ARTIFACTS_DIR, executable when it may be run; a run keeps the versions it started with, and naming an artifact holds it, so no run can change it. A command saves what it makes with kestrel artifacts put <name> <file>.`;
function commandArtifactsOf(value) {
  if (!Array.isArray(value)) return { problem: `write it as a list of the factory's artifact names, such as ["triage.sh"].` };
  if (value.length > COMMAND_ARTIFACTS_MAX) return { problem: `at most ${COMMAND_ARTIFACTS_MAX} artifacts on one stage.` };
  const names = [];
  const seen = /* @__PURE__ */ new Set();
  for (const [index, raw] of value.entries()) {
    const problem = artifactNameProblem(raw);
    if (problem) return { problem, at: index };
    const name = raw.trim();
    const key = artifactNameKey(name);
    if (seen.has(key)) return { problem: `\u201C${name}\u201D is named twice.`, at: index };
    seen.add(key);
    names.push(name);
  }
  return { names };
}

// ../core/sha256.ts
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);

// ../factories/factory-cards.ts
var CARD_TEMPLATES_MAX = 24;
var CARD_SLOTS_MAX = 24;
var CARD_BLOCKS_MAX = 40;
var CARD_TITLE_MAX = 120;
var CARD_SUMMARY_MAX = 300;
var CARD_LABEL_MAX = 80;
var CARD_STRING_MAX = 4e3;
var CARD_VALUE_MAX = 200;
var CARD_COLUMNS_MAX = 12;
var CARD_ROWS_MAX = 200;
var CARD_LIST_MAX = 200;
var CARD_METRICS_MAX = 24;
var CARD_EVIDENCE_MAX = 40;
var CARD_CHART_BARS_MAX = 24;
var CARD_RISK_TEXT_MAX = 1e3;
var CARD_DATA_MAX = 128 * 1024;
var CARD_PAYLOAD_MAX = 256 * 1024;
var CARD_DRAWN_MAX = 192 * 1024;
var CARD_EXPIRES_MINUTES_MAX = 7 * 24 * 60;
var SLOT_KINDS = ["text", "value", "digest", "time", "number", "list", "metrics", "table", "risk", "evidence", "diff", "chart"];
var BLOCK_TYPES = ["heading", "text", "fact", "scope", "metrics", "table", "risk", "evidence", "diff", "chart"];
var RISK_LEVELS = ["low", "medium", "high", "critical"];
var DECISION_ROLES = ["approve", "revise", "decline"];
var NOTE_RULES = ["none", "optional", "required"];
var READS = {
  heading: ["text", "value"],
  text: ["text", "value"],
  fact: ["value", "digest", "time", "number"],
  scope: ["list"],
  metrics: ["metrics"],
  table: ["table"],
  risk: ["risk"],
  evidence: ["evidence"],
  diff: ["diff"],
  chart: ["chart"]
};
var CardProblem = class extends Error {
  path;
  constructor(path, message) {
    super(`${path}: ${message}`);
    this.path = path;
  }
};
var fail4 = (path, what) => {
  throw new CardProblem(path, what);
};
var attempt = (read2) => {
  try {
    return { ok: true, value: read2() };
  } catch (error) {
    if (error instanceof CardProblem) return { ok: false, problem: error.message, path: error.path };
    throw error;
  }
};
var ID = /^[A-Za-z][\w-]{0,39}$/;
var isCardId = (v) => typeof v === "string" && ID.test(v);
var obj4 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
var plainText = (text2) => text2.replace(/\r\n?/g, "\n").replace(CONTROLS, "");
function str(value, path, max, required = true) {
  if (value === void 0 || value === null) {
    if (required) fail4(path, "it is missing.");
    return "";
  }
  if (typeof value !== "string") fail4(path, "write it as text.");
  const text2 = plainText(value);
  if (required && text2.trim().length === 0) fail4(path, "it is empty.");
  if (text2.length > max) fail4(path, `at most ${max} characters (it has ${text2.length}).`);
  if (holdsKey(text2)) fail4(path, "it looks like it holds a secret (a key or a token). A card never shows one: name where it is kept instead.");
  return text2;
}
var optStr = (value, path, max) => {
  if (value === void 0 || value === null) return void 0;
  const text2 = str(value, path, max, false);
  return text2.length > 0 ? text2 : void 0;
};
function list(value, path, max) {
  if (!Array.isArray(value)) fail4(path, "write it as a list.");
  if (value.length > max) fail4(path, `at most ${max} (it has ${value.length}).`);
  return value;
}
function whole(value, path, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) fail4(path, `a whole number from ${min} to ${max}.`);
  return value;
}
function onlyKeys(value, path, allowed) {
  const extra = Object.keys(value).find((k) => !allowed.includes(k));
  if (extra) fail4(`${path}.${extra}`, `a card does not take "${extra}" here. It takes: ${allowed.join(", ")}.`);
}
var scopeItems = (value, path, max) => list(value, path, max).map((raw, i) => {
  const at = `${path}[${i}]`;
  if (!obj4(raw)) return fail4(at, 'write it as { "label", "detail" }.');
  onlyKeys(raw, at, ["label", "detail"]);
  const detail = optStr(raw.detail, `${at}.detail`, CARD_STRING_MAX);
  return { label: str(raw.label, `${at}.label`, CARD_STRING_MAX), ...detail ? { detail } : {} };
});
var metricItems = (value, path, max) => list(value, path, max).map((raw, i) => {
  const at = `${path}[${i}]`;
  if (!obj4(raw)) return fail4(at, 'write it as { "label", "value", "detail" }.');
  onlyKeys(raw, at, ["label", "value", "detail"]);
  const detail = optStr(raw.detail, `${at}.detail`, CARD_STRING_MAX);
  return { label: str(raw.label, `${at}.label`, CARD_LABEL_MAX), value: str(raw.value, `${at}.value`, CARD_VALUE_MAX), ...detail ? { detail } : {} };
});
var evidenceItems = (value, path, max) => list(value, path, max).map((raw, i) => {
  const at = `${path}[${i}]`;
  if (!obj4(raw)) return fail4(at, 'write it as { "label", "text", "source" }.');
  onlyKeys(raw, at, ["label", "text", "source"]);
  const source = optStr(raw.source, `${at}.source`, CARD_VALUE_MAX);
  return { label: str(raw.label, `${at}.label`, CARD_LABEL_MAX), text: str(raw.text, `${at}.text`, CARD_STRING_MAX), ...source ? { source } : {} };
});
function rows(value, path, max, columns) {
  return list(value, path, max).map((row, i) => {
    const cells = list(row, `${path}[${i}]`, columns);
    if (cells.length !== columns) fail4(`${path}[${i}]`, `a row has one cell per column (${columns}); it has ${cells.length}.`);
    return cells.map((c, j) => str(typeof c === "number" ? String(c) : c, `${path}[${i}][${j}]`, CARD_STRING_MAX, false));
  });
}
function columnsOf(value, path) {
  const cols = list(value, path, CARD_COLUMNS_MAX).map((c, i) => str(c, `${path}[${i}]`, CARD_LABEL_MAX));
  if (cols.length === 0) fail4(path, "a table has at least one column.");
  return cols;
}
function riskOf(value, path) {
  if (!obj4(value)) return fail4(path, 'write it as { "level", "text" }.');
  onlyKeys(value, path, ["level", "text"]);
  if (!RISK_LEVELS.includes(value.level)) fail4(`${path}.level`, `one of ${RISK_LEVELS.join(", ")}.`);
  return { level: value.level, text: str(value.text, `${path}.text`, CARD_RISK_TEXT_MAX) };
}
var DIGEST = /^sha256:[0-9a-f]{64}$/;
var ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
var SLOT_KEYS = ["kind", "label", "required", "max", "min", "maxItems", "columns", "unit"];
var ITEM_DEFAULTS = { list: CARD_LIST_MAX, metrics: CARD_METRICS_MAX, evidence: CARD_EVIDENCE_MAX, table: CARD_ROWS_MAX, chart: CARD_CHART_BARS_MAX };
function readSlot(value, path) {
  if (!obj4(value)) return fail4(path, 'write it as { "kind", "label" }.');
  onlyKeys(value, path, SLOT_KEYS);
  if (!SLOT_KINDS.includes(value.kind)) fail4(`${path}.kind`, `one of ${SLOT_KINDS.join(", ")}.`);
  const kind = value.kind;
  const slot = { kind, label: str(value.label, `${path}.label`, CARD_LABEL_MAX) };
  if (value.required !== void 0 && typeof value.required !== "boolean") fail4(`${path}.required`, "true or false.");
  if (value.required === true) slot.required = true;
  const only = (key, kinds) => {
    if (value[key] !== void 0 && !kinds.includes(kind)) fail4(`${path}.${key}`, `only a ${kinds.join(" or ")} slot takes "${key}".`);
  };
  only("max", ["text", "number"]);
  only("min", ["number"]);
  only("maxItems", ["list", "metrics", "evidence", "table", "chart"]);
  only("columns", ["table"]);
  only("unit", ["chart"]);
  if (kind === "text" && value.max !== void 0) slot.max = whole(value.max, `${path}.max`, 1, CARD_STRING_MAX);
  if (kind === "number") {
    for (const key of ["min", "max"]) {
      if (value[key] === void 0) continue;
      if (typeof value[key] !== "number" || !Number.isFinite(value[key])) fail4(`${path}.${key}`, "a finite number.");
      slot[key] = value[key];
    }
    if (slot.min !== void 0 && slot.max !== void 0 && slot.min > slot.max) fail4(`${path}.min`, "it is above max.");
  }
  const itemsMax = ITEM_DEFAULTS[kind];
  if (itemsMax !== void 0 && value.maxItems !== void 0) slot.maxItems = whole(value.maxItems, `${path}.maxItems`, 1, itemsMax);
  if (kind === "table") {
    if (value.columns === void 0) fail4(`${path}.columns`, "a table slot names its columns.");
    slot.columns = columnsOf(value.columns, `${path}.columns`);
  }
  if (kind === "chart" && value.unit !== void 0) slot.unit = str(value.unit, `${path}.unit`, 20);
  return slot;
}
var BLOCK_KEYS = ["type", "from", "title", "text", "label", "level", "items", "columns", "rows"];
function readBlock(value, path, slots) {
  if (!obj4(value)) return fail4(path, 'write it as { "type", \u2026 }.');
  onlyKeys(value, path, BLOCK_KEYS);
  if (!BLOCK_TYPES.includes(value.type)) fail4(`${path}.type`, `one of ${BLOCK_TYPES.join(", ")}.`);
  const type = value.type;
  const title = optStr(value.title, `${path}.title`, CARD_LABEL_MAX);
  const titled = title && (type === "scope" || type === "metrics" || type === "table" || type === "evidence" || type === "chart") ? { title } : {};
  if (title && !("title" in titled)) fail4(`${path}.title`, `a ${type} block has no title.`);
  if (value.from !== void 0) {
    const from = str(value.from, `${path}.from`, 40);
    const slot = slots[from];
    if (!slot) return fail4(`${path}.from`, `there is no slot "${from}". The slots are: ${Object.keys(slots).join(", ") || "none"}.`);
    if (!READS[type].includes(slot.kind)) fail4(`${path}.from`, `a ${type} block reads a ${READS[type].join(" or ")} slot; "${from}" is ${slot.kind}.`);
    const statics = ["text", "level", "items", "columns", "rows"].filter((k) => value[k] !== void 0);
    if (statics.length > 0) fail4(`${path}.${statics[0]}`, "a block that reads a slot takes its content from the slot only.");
    const label2 = type === "fact" ? { label: str(value.label ?? slot.label, `${path}.label`, CARD_LABEL_MAX) } : {};
    if (type !== "fact" && value.label !== void 0) fail4(`${path}.label`, "only a fact block has a label.");
    return { type, from, ...titled, ...label2 };
  }
  switch (type) {
    case "heading":
    case "text":
      return { type, text: str(value.text, `${path}.text`, type === "heading" ? CARD_LABEL_MAX * 2 : CARD_STRING_MAX) };
    case "fact":
      return { type, label: str(value.label, `${path}.label`, CARD_LABEL_MAX), text: str(value.text, `${path}.text`, CARD_VALUE_MAX) };
    case "scope":
      return { type, ...titled, items: scopeItems(value.items, `${path}.items`, CARD_LIST_MAX) };
    case "metrics":
      return { type, ...titled, items: metricItems(value.items, `${path}.items`, CARD_METRICS_MAX) };
    case "evidence":
      return { type, ...titled, items: evidenceItems(value.items, `${path}.items`, CARD_EVIDENCE_MAX) };
    case "table": {
      const columns = columnsOf(value.columns, `${path}.columns`);
      return { type, ...titled, columns, rows: rows(value.rows ?? [], `${path}.rows`, CARD_ROWS_MAX, columns.length) };
    }
    case "risk": {
      const risk = riskOf({ level: value.level, text: value.text }, path);
      return { type, level: risk.level, text: risk.text };
    }
    case "diff":
    case "chart":
      return fail4(`${path}.from`, `a ${type} block shows a stage's data: name its slot with "from".`);
  }
}
function readTemplateBody(value, path) {
  if (!obj4(value)) return fail4(path, 'write the template as { "title", "slots", "blocks" }.');
  onlyKeys(value, path, ["title", "summary", "slots", "blocks", "plan", "expires"]);
  const title = str(value.title, `${path}.title`, CARD_TITLE_MAX);
  const summary = optStr(value.summary, `${path}.summary`, CARD_SUMMARY_MAX);
  const rawSlots = value.slots ?? {};
  if (!obj4(rawSlots)) return fail4(`${path}.slots`, "write the slots as an object, each id with its slot.");
  const ids = Object.keys(rawSlots);
  if (ids.length > CARD_SLOTS_MAX) fail4(`${path}.slots`, `at most ${CARD_SLOTS_MAX} slots (it has ${ids.length}).`);
  const slots = {};
  for (const id of ids) {
    if (!ID.test(id)) fail4(`${path}.slots.${id}`, "a slot id is a letter, then up to 39 letters, digits, - or _.");
    slots[id] = readSlot(rawSlots[id], `${path}.slots.${id}`);
  }
  const blocks = list(value.blocks, `${path}.blocks`, CARD_BLOCKS_MAX).map((b, i) => readBlock(b, `${path}.blocks[${i}]`, slots));
  if (blocks.length === 0) fail4(`${path}.blocks`, "a card shows at least one block.");
  const named = (key, kind) => {
    if (value[key] === void 0 || value[key] === null) return void 0;
    const id = str(value[key], `${path}.${key}`, 40);
    if (slots[id]?.kind !== kind) fail4(`${path}.${key}`, `name a slot of kind ${kind}.`);
    return id;
  };
  const plan = named("plan", "digest");
  const expires = named("expires", "time");
  return { title, ...summary ? { summary } : {}, slots, blocks, ...plan ? { plan } : {}, ...expires ? { expires } : {} };
}
var CARD_TEMPLATE_SIZE_MAX = 64 * 1024;
function readTemplate(value, path) {
  let size = 0;
  try {
    size = JSON.stringify(value)?.length ?? 0;
  } catch {
    fail4(path, "a template is plain JSON.");
  }
  if (size > CARD_TEMPLATE_SIZE_MAX) fail4(path, `a template is at most ${CARD_TEMPLATE_SIZE_MAX} characters as JSON (this one is ${size}).`);
  return readTemplateBody(value, path);
}
function parseTemplates(value, path = "cards") {
  return attempt(() => {
    if (!obj4(value)) return fail4(path, "write the card templates as an object, each id with its template.");
    const ids = Object.keys(value);
    if (ids.length > CARD_TEMPLATES_MAX) fail4(path, `at most ${CARD_TEMPLATES_MAX} card templates (it has ${ids.length}).`);
    const out = {};
    for (const id of ids) {
      if (!ID.test(id)) fail4(`${path}.${id}`, "a template id is a letter, then up to 39 letters, digits, - or _.");
      out[id] = readTemplate(value[id], `${path}.${id}`);
    }
    return out;
  });
}
function parseDecision(value, path) {
  return attempt(() => {
    if (!obj4(value)) return fail4(path, 'write it as { "role": "approve" | "revise" | "decline", "note": "none" | "optional" | "required" }.');
    onlyKeys(value, path, ["role", "note"]);
    if (!DECISION_ROLES.includes(value.role)) fail4(`${path}.role`, `one of ${DECISION_ROLES.join(", ")}.`);
    if (value.note !== void 0 && !NOTE_RULES.includes(value.note)) fail4(`${path}.note`, `one of ${NOTE_RULES.join(", ")}.`);
    const role = value.role;
    return { role, note: value.note ?? (role === "approve" ? "none" : "optional") };
  });
}
var cardReads = {
  attempt,
  fail: fail4,
  obj: obj4,
  onlyKeys,
  list,
  text: str,
  optText: optStr,
  evidence: evidenceItems,
  isDigest: (v) => DIGEST.test(v),
  isTime: (v) => ISO_TIME.test(v) && !Number.isNaN(Date.parse(v))
};

// ../factories/factory-card-compose.ts
var OWN_BLOCKS = 2;
var PROPOSED_TITLE = "Proposed actions";
var RECOMMENDED_TITLE = "Recommended, not offered here";
var WHY_BOUND = "x".repeat(400);
var RESERVED_TITLES = [PROPOSED_TITLE, RECOMMENDED_TITLE].map((t) => t.toLowerCase());
function parseCompose(value, path) {
  return cardReads.attempt(() => {
    if (value === true) return {};
    if (!cardReads.obj(value)) return cardReads.fail(path, 'write true, or { "blocks": [types], "maxBlocks" }.');
    cardReads.onlyKeys(value, path, ["blocks", "maxBlocks"]);
    const rule = {};
    if (value.blocks !== void 0) {
      const types = cardReads.list(value.blocks, `${path}.blocks`, BLOCK_TYPES.length);
      if (types.length === 0) cardReads.fail(`${path}.blocks`, "name at least one block type, or leave it out for all.");
      types.forEach((t, i) => {
        if (!BLOCK_TYPES.includes(t)) cardReads.fail(`${path}.blocks[${i}]`, `one of ${BLOCK_TYPES.join(", ")}.`);
      });
      rule.blocks = [...new Set(types)];
    }
    if (value.maxBlocks !== void 0) {
      const top = CARD_BLOCKS_MAX - OWN_BLOCKS;
      if (typeof value.maxBlocks !== "number" || !Number.isInteger(value.maxBlocks) || value.maxBlocks < 1 || value.maxBlocks > top) cardReads.fail(`${path}.maxBlocks`, `a whole number from 1 to ${top}.`);
      rule.maxBlocks = value.maxBlocks;
    }
    return rule;
  });
}
function parseRequire(value, path) {
  return cardReads.attempt(() => {
    if (!cardReads.obj(value)) return cardReads.fail(path, 'write it as { "plan"?: true, "expires"?: true, "evidence"?: n, "blocks"?: { <type>: n } }.');
    cardReads.onlyKeys(value, path, ["plan", "expires", "evidence", "blocks"]);
    const out = {};
    for (const key of ["plan", "expires"]) {
      if (value[key] === void 0 || value[key] === false) continue;
      if (value[key] !== true) cardReads.fail(`${path}.${key}`, "write true, or leave it out.");
      out[key] = true;
    }
    const count = (v, at, max) => {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) cardReads.fail(at, `a whole number from 1 to ${max}.`);
      return v;
    };
    if (value.evidence !== void 0) out.evidence = count(value.evidence, `${path}.evidence`, CARD_EVIDENCE_MAX * 4);
    if (value.blocks !== void 0) {
      if (!cardReads.obj(value.blocks)) cardReads.fail(`${path}.blocks`, "write it as { <block type>: how many }.");
      const blocks = {};
      for (const [type, n] of Object.entries(value.blocks)) {
        if (!BLOCK_TYPES.includes(type)) cardReads.fail(`${path}.blocks.${type}`, `one of ${BLOCK_TYPES.join(", ")}.`);
        blocks[type] = count(n, `${path}.blocks.${type}`, CARD_BLOCKS_MAX);
      }
      if (Object.keys(blocks).length > 0) out.blocks = blocks;
    }
    return out;
  });
}

// workflow.ts
var WORKFLOW_STAGES_MAX = 40;
var WORKFLOW_NAME_MAX = 80;
var STAGE_NAME_MAX = 80;
var STAGE_PROMPT_MAX = 8e3;
var STAGE_COMMAND_MAX = 2e3;
var WHEN_MAX = 300;
var STAGE_TO_MAX = 8;
var RETRIES_MAX = 5;
var DEFAULT_RETRIES = 1;
var STAGE_MINUTES_MAX = 24 * 60;
var DEFAULT_SESSION_MINUTES = 60;
var DEFAULT_COMMAND_MINUTES = 10;
var FACTORY_COMPUTERS_MAX = 8;
var COMPUTER_REF_MAX = 80;
var COMPUTER_LABEL_MAX = 200;
var LIMIT_STAGES_MAX = 200;
var DEFAULT_LIMIT_STAGES = 20;
var LIMIT_MINUTES_MAX = 7 * 24 * 60;
var DEFAULT_LIMIT_MINUTES = 8 * 60;
var WORKFLOW_TEXT_MAX = 2e5;
var REQUEST_ACTION_WORDS = `An action stage, {"action": "<name>"}, is a step Kestrel itself carries out on the run's branch (its lead session's, which every role stage of the run works in), exactly as the built-in pull request workflow does: open-draft or open-request (pushes the branch, never forced and never a base branch, and opens the request with text written from its commits; an open one is taken instead), mark-ready, review (an adversarial review, in rounds), watch-ci (Autopilot fixes failing checks), merge-when-green (Autopilot merges once the host says the request is ready; nothing merges without this stage), wait-for-merge (waits for a person to merge it), watch-base-pipeline (watches the target branch after the merge), mark-complete. A step done passes by the stage's pass way; a closed request or a failure stops the run with the reason, and a stopped Autopilot holds it, saying why.`;
var WORKFLOW_STAGE_WORDS = `A workflow stage, {"workflow": "<id or name of another workflow of the same factory>", "project": "<a repository key; this run's project when left out>", "options": {answers to its options}, "waits": true or false}, starts a run of that workflow led by the same session, with what came into this run and where it got to (the stage's prompt, when it has one, goes in front): with waits true (the default) this run waits and passes when that run ends, or fails when it stops; with waits false it hands over and goes on at once. A workflow never starts itself or one that comes back to it, runs started this way go at most ${CHAIN_DEPTH_MAX} deep, and the pull request workflow is never started this way.`;
var FACTORY_REQUEST_WORDS = `A request stage, {"factory": "<id or name of another factory of the account>", "project": "<one of that factory's repository keys, when it is about one>", "waits": true or false}, asks that factory for what the stage's prompt says (required), with what came into this run and where it got to: it arrives there and that factory's foreman routes it to its own workflow, agents and gates; nothing in the request chooses inside it. With waits true (the default) this run waits and passes when that factory's work finished, or fails when it stopped, could not start or was declined; with waits false it asks and goes on. Never The Nest or this run's own factory (use a workflow stage there); one run sends at most ${REQUESTS_PER_RUN} requests, and runs started by other runs, across factories too, go at most ${CHAIN_DEPTH_MAX} deep.`;
var CARD_WORDS = `Optionally cards: { <id>: { title, summary?, slots: { <id>: { kind: text|value|digest|time|number|list|metrics|table|risk|evidence|diff|chart, label, required?, columns (a table's) } }, blocks: [{ type: heading|text|fact|scope|metrics|table|risk|evidence|diff|chart, from: <slot> or its own static words }], plan?: <digest slot>, expires?: <time slot> } }, or the name of a template in the factory's card library: nothing in a card runs, links or styles, and every string is plain text. A role or agent stage with "card": { "template" } reports that card's data with stage_report's card. A gate with "card": { "template", "from": <that stage>, "expiresMinutes"? } shows it as a decision card: every way of it takes "decision": { "role": approve|revise|decline, "note": none|optional|required }, and Kestrel itself snapshots what was shown and holds an approval to it. A stage with "requires": <that gate> runs only under an approval of the data shown, unchanged and unexpired. Or, with no template: a role or agent stage with "card": { "compose": true } (or { "compose": { "blocks"?: [types], "maxBlocks"? } }) builds its card when it reports, laying out those native blocks as its findings call for and proposing actions ({ operation, label, rationale, evidence? }); a gate with "card": { "from": <that stage> } shows it, and each way's decision may name the "operation" it authorizes (its stage id when not said) and, for a way that approves, "require": { plan?, expires?, evidence?, blocks? } minima. An approving way is offered only when the stage proposed its operation and the minima hold, wherever on the card they are shown; a way that does not approve is always offered; a proposal no way authorizes is shown only as a recommendation, with no control.`;
var WORKFLOW_FORMAT_WORDS = `The definition is JSON: name, start, stages (each with does: one of role, agent, action, workflow, factory, command or gate; prompt; to: the next stages, each with when, and on "pass" or "fail" where it is a way for a result, and on a way to "end" optionally as "failed" so the run ends as a failure (use it where a handled failure, such as a fail way to an investigation, still reaches the end) or as "done" so it ends as a success even though a stage failed on the way (use it where the failure was dealt with, such as a review whose findings were fixed and passed by a second review stage); retries, minutes, same; and on a role or agent stage optionally preset: the id of a preset from Settings \u2192 Models & roles \u2192 Who does what that its session runs on, with the agent's or role's instructions unchanged; when that preset cannot run, the stage runs on the agent's own runner and fallbacks, or the role's), limits (stages, minutes), and optionally project, on (the computers that may run it, in order, each by its name; Kestrel keeps which computer it is, so renaming it later changes nothing), quiet and archiveOnSuccess. Set archiveOnSuccess to true to archive sessions created by a successful run. The session that requested it stays open. A scheduled run that ends as failed keeps its worktree so Retry stage can go on in it, for as long as the user set in Settings \u2192 Git (7 days unless changed). Set keepFailedRunDays (0 to 90, or "always" to keep it until the user removes it) to override that for this workflow: 0 keeps only the run's report and history, which suits a check that runs often. Set quiet to true to suppress successful completion notices while keeping failures and requests for input. A command can read and write the factory store with kestrel store. Session stages can use the store tools, list tickets with ticket_list, and send run_note to active runs in the same factory. A factory input can collect arrivals into the store for later runs. Optionally options: fields whoever starts a run answers (each { id, label, kind: choice, choices, toggle, text or number, values, default, required }, and each of values { id, label }, its id any one line of text such as "4.1"); a gate may carry a form of the same fields; a stage may carry only, and a way out if, a condition over the answers ({ field, equals | includes | on | answered }, or all / any / not of those; a gate's field is "stage.field", what a session stage came to is "stage.outcome", "stage.sentBack", "stage.failures"). ${CARD_WORDS} The start stage may be a command. A command stage may set "endSuccessfullyOn": [10] to finish the run successfully on those exit codes (distinct integers from 1 to 125. Choose codes from 3 to 125 for scripts). Exit 0 follows the pass way and other nonzero codes still fail. Commands run in the lead\u2019s worktree or its plain project folder. At most ${WORKFLOW_STAGES_MAX} stages. A definition that does not parse, or where some answers leave a stage with no way out, is refused before any card, naming the place and the reason. ${REQUEST_ACTION_WORDS} ${WORKFLOW_STAGE_WORDS} ${FACTORY_REQUEST_WORDS} ${STEP_ACTION_WORDS} ${COMMAND_INPUT_WORDS} ${COMMAND_SECRETS_WORDS} ${COMMAND_ARTIFACTS_WORDS}`;
var END = "end";
var WORKFLOW_ACTIONS = ["open-draft", "open-request", "mark-ready", "review", "watch-ci", "merge-when-green", "wait-for-merge", "watch-base-pipeline", "mark-complete", "propose-ticket-move", "notify", "ticket-comment", "create-ticket", "request-comment", "request-label", "wait", "store", "followup"];
var isWorkflowAction = (value) => WORKFLOW_ACTIONS.includes(value);
var WORKFLOW_INPUT_KINDS = ["session", "schedule", "ticket", "pull-request", "hook", "slack"];
var STAGE_KINDS = ["role", "agent", "action", "command", "gate", "workflow", "request"];
var WAY_OUTCOMES = ["pass", "fail"];
var END_AS = ["failed", "done"];
var STORED = { roles: [], agents: [], lenient: true };
var INPUTS_MOVED = 'what starts work belongs to the factory now, not to a workflow: leave "inputs" out, and add the input to the factory (its schedule, tickets, review requests or incoming addresses), sending it to this workflow or to the foreman.';
var stageKind = (does) => "role" in does ? "role" : "agent" in does ? "agent" : "action" in does ? "action" : "command" in does ? "command" : "workflow" in does ? "workflow" : "factory" in does ? "request" : "gate";
var isSessionStage = (stage) => {
  const kind = stageKind(stage.does);
  return kind === "role" || kind === "agent";
};
var STAGE_ID = /^[A-Za-z][\w-]{0,39}$/;
var obj5 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text = (value) => typeof value === "string" ? value.trim() : "";
var Problem3 = class extends Error {
  path;
  constructor(message, path) {
    super(message);
    this.path = path;
  }
};
var fail5 = (where, what) => {
  throw new Problem3(`${where}: ${what}`, where);
};
function wholeIn(value, where, min, max, fallback) {
  if (value === void 0 || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) fail5(where, `a whole number from ${min} to ${max}.`);
  return value;
}
function boundedText(value, where, max, required) {
  if (value !== void 0 && value !== null && typeof value !== "string") fail5(where, "write it as text.");
  const t = text(value);
  if (required && t.length === 0) fail5(where, "it is missing.");
  if (t.length > max) fail5(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail5(where, "it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.");
  return t;
}
function readDoes(value, where, known) {
  if (!obj5(value)) return fail5(where, 'say what the stage does: { "role" }, { "agent" }, { "action" }, { "command" }, { "workflow" }, { "factory" } or { "gate": true }.');
  const doesKeys = STAGE_KINDS.map((kind) => kind === "request" ? "factory" : kind);
  const keys2 = Object.keys(value).filter((k) => doesKeys.includes(k));
  if (keys2.length !== 1) return fail5(where, "a stage does exactly one of role, agent, action, command, workflow, factory or gate.");
  const key = keys2[0];
  if (key === "role") {
    const name = boundedText(value.role, `${where}.role`, 80, true);
    if (known.lenient) return { role: name };
    const role = roleNamed(name, known.roles);
    if (!role) return fail5(`${where}.role`, `there is no role "${name}". The roles are: ${known.roles.map((r) => r.name).join(", ")}.`);
    return { role: role.id };
  }
  if (key === "agent") {
    const name = boundedText(value.agent, `${where}.agent`, 80, true);
    if (known.lenient) return { agent: name };
    const agent = known.agents.find((a) => a.id === name) ?? known.agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!agent) return fail5(`${where}.agent`, known.agents.length > 0 ? `there is no agent "${name}". The agents are: ${known.agents.map((a) => a.name).join(", ")}.` : `there is no agent "${name}": the account has no agents yet.`);
    return { agent: agent.id };
  }
  if (key === "action") {
    if (!isWorkflowAction(value.action)) return fail5(`${where}.action`, `there is no action "${String(value.action)}". The actions are: ${WORKFLOW_ACTIONS.join(", ")}.`);
    if (!isStepAction(value.action)) return { action: value.action };
    try {
      const params = readStepParams(value.action, value, where, known.home?.id === NEST_ID);
      const problem = value.action === "notify" && known.channels ? notifyChannelProblem(params, known.channels) : null;
      if (problem) throw new StepProblem(`${where}.${problem.field}`, problem.problem);
      return { action: value.action, ...params };
    } catch (error) {
      if (error instanceof StepProblem) throw new Problem3(error.message, error.where);
      throw error;
    }
  }
  if (key === "command") return { command: boundedText(value.command, `${where}.command`, STAGE_COMMAND_MAX, true) };
  if (key === "workflow") return readCall(value, where, known);
  if (key === "factory") return readRequest(value, where, known);
  if (value.gate !== true && value.gate !== "card") return fail5(`${where}.gate`, `write { "gate": true }; the question is the stage's prompt and its choices are its "to".`);
  return { gate: true };
}
function readCall(value, where, known) {
  const named = boundedText(value.workflow, `${where}.workflow`, 80, true);
  if (known.builtIn?.(named)) fail5(`${where}.workflow`, `"${named}" is built into Kestrel and is not started by another workflow.`);
  const target = known.workflows ? known.workflows.find((w) => w.id === named) ?? known.workflows.find((w) => w.name.toLowerCase() === named.toLowerCase()) : void 0;
  if (known.workflows && !known.lenient && !target) {
    fail5(`${where}.workflow`, known.workflows.length > 0 ? `there is no workflow "${named}" in this factory. Its workflows are: ${known.workflows.map((w) => `${w.name} (${w.id})`).join(", ")}.` : `there is no workflow "${named}" in this factory: it has no other workflows yet.`);
  }
  const id = target?.id ?? named;
  if (known.self && id === known.self) fail5(`${where}.workflow`, "a workflow cannot start itself: loop back to one of its own stages instead.");
  const project = value.project === void 0 || value.project === null ? void 0 : boundedText(value.project, `${where}.project`, 300, true);
  if (value.waits !== void 0 && typeof value.waits !== "boolean") fail5(`${where}.waits`, "write true (this run waits for the other run's outcome) or false (it hands over and goes on).");
  let options;
  if (value.options !== void 0 && value.options !== null) {
    if (!obj5(value.options)) fail5(`${where}.options`, "give the answers as an object, each option's id with its answer.");
    if (holdsKey(JSON.stringify(value.options))) fail5(`${where}.options`, "it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.");
    const read2 = target ? checkAnswers(target.options, value.options, `${where}.options`, true) : null;
    if (read2 && !read2.ok) throw new Problem3(read2.problem, where);
    options = read2 && read2.ok ? onlyGiven(read2.answers, value.options) : value.options;
  }
  return { workflow: id, ...project ? { project } : {}, ...options && Object.keys(options).length > 0 ? { options } : {}, waits: value.waits !== false };
}
function readRequest(value, where, known) {
  const named = boundedText(value.factory, `${where}.factory`, 80, true);
  if (named === NEST_ID || named.toLowerCase() === NEST_NAME.toLowerCase()) fail5(`${where}.factory`, NEST_TAKES_NO_REQUESTS);
  if (known.home && (named === known.home.id || named.toLowerCase() === known.home.name.toLowerCase())) fail5(`${where}.factory`, OWN_FACTORY_REFUSAL);
  const target = known.factories ? known.factories.find((f) => f.id === named) ?? known.factories.find((f) => f.name.toLowerCase() === named.toLowerCase()) : void 0;
  if (known.factories && !known.lenient && !target) fail5(`${where}.factory`, notAFactoryRefusal(named, known.factories.map((f) => f.name)));
  const project = value.project === void 0 || value.project === null ? void 0 : boundedText(value.project, `${where}.project`, 300, true);
  if (project && target && !target.projects.includes(project)) fail5(`${where}.project`, projectNotThereRefusal(project, target.name));
  if (value.waits !== void 0 && typeof value.waits !== "boolean") fail5(`${where}.waits`, "write true (this run waits for the other factory's outcome) or false (it asks and goes on).");
  return { factory: target?.id ?? named, ...project ? { project } : {}, waits: value.waits !== false };
}
var onlyGiven = (answers, given) => Object.fromEntries(Object.entries(answers).filter(([id]) => id in given));
function readTo(value, where, kind) {
  if (!Array.isArray(value) || value.length === 0) return fail5(where, kind === "gate" ? 'a gate needs at least one choice: list them in "to".' : 'say where the work goes next: at least one { "stage", "when" }, or { "stage": "end" }.');
  if (value.length > STAGE_TO_MAX) return fail5(where, `at most ${STAGE_TO_MAX} ways out of a stage.`);
  const seen = /* @__PURE__ */ new Set();
  return value.map((raw, i) => {
    const at = `${where}[${i}]`;
    if (!obj5(raw)) return fail5(at, 'write it as { "stage", "when" }.');
    const stage = boundedText(raw.stage, `${at}.stage`, 40, true);
    const when = boundedText(raw.when, `${at}.when`, WHEN_MAX, value.length > 1 || kind === "gate");
    if (raw.on !== void 0 && !WAY_OUTCOMES.includes(raw.on)) fail5(`${at}.on`, 'write "pass" or "fail".');
    if (raw.on !== void 0 && kind === "gate") fail5(`${at}.on`, 'a gate is answered, so it has no pass or failure: leave "on" out.');
    if (raw.if !== void 0 && raw.if !== null && raw.on === "fail") fail5(`${at}.if`, "a failure goes where it goes: only a way it passes by is offered by a condition.");
    if (raw.as !== void 0 && raw.as !== null) {
      if (!END_AS.includes(raw.as)) fail5(`${at}.as`, 'write "failed" (the run ends as a failure) or "done" (it ends as a success, whatever failed on the way), or leave "as" out.');
      if (stage !== END) fail5(`${at}.as`, 'only a way to "end" says how the run ends.');
    }
    const id = `${stage}|${raw.on ?? ""}`;
    if (seen.has(id)) fail5(`${at}.stage`, `"${stage}" is named twice here.`);
    seen.add(id);
    let decision;
    if (raw.decision !== void 0 && raw.decision !== null) {
      if (kind !== "gate") fail5(`${at}.decision`, "only a gate's way decides something.");
      const { operation, require: require2, ...plain2 } = obj5(raw.decision) ? raw.decision : { operation: void 0, require: void 0 };
      const read2 = parseDecision(obj5(raw.decision) ? plain2 : raw.decision, `${at}.decision`);
      if (!read2.ok) throw new Problem3(read2.problem, read2.path);
      decision = read2.value;
      if (operation !== void 0 && operation !== null) {
        if (!isCardId(operation)) fail5(`${at}.decision.operation`, "an operation id: a letter, then up to 39 letters, digits, - or _.");
        decision = { ...decision, operation };
      }
      if (require2 !== void 0 && require2 !== null) {
        const req = parseRequire(require2, `${at}.decision.require`);
        if (!req.ok) throw new Problem3(req.problem, req.path);
        if (decision.role !== "approve") fail5(`${at}.decision.require`, "only a way that approves has minima: a card can always be sent back or declined.");
        decision = { ...decision, require: req.value };
      }
    }
    return { stage, when, ...raw.on === "pass" || raw.on === "fail" ? { on: raw.on } : {}, ...raw.as === "failed" || raw.as === "done" ? { as: raw.as } : {}, ...decision ? { decision } : {} };
  });
}
function readStage(id, value, known) {
  const where = `stages.${id}`;
  if (!obj5(value)) return fail5(where, "write the stage as an object.");
  const does = readDoes(value.does, `${where}.does`, known);
  const kind = stageKind(does);
  const session = kind === "role" || kind === "agent";
  const same = value.same === void 0 || value.same === null ? null : boundedText(value.same, `${where}.same`, 40, true);
  if (same !== null && !session) fail5(`${where}.same`, "only a role or agent stage carries on in another stage's session.");
  if (obj5(value.does) && value.does.gate === "card" && !(obj5(value.card) && value.card.from !== void 0 && value.card.from !== null)) fail5(`${where}.does.gate`, `{ "gate": "card" } is a gate that shows a decision card: give it "card": { "from" } (and "template" when it shows a template's card), or write { "gate": true }.`);
  return {
    name: boundedText(value.name ?? id, `${where}.name`, STAGE_NAME_MAX, true),
    does,
    prompt: boundedText(value.prompt, `${where}.prompt`, STAGE_PROMPT_MAX, session || kind === "gate" || kind === "request" || "action" in does && stepSendsPrompt(does.action)),
    same,
    retries: wholeIn(value.retries, `${where}.retries`, 0, RETRIES_MAX, kind === "gate" ? 0 : DEFAULT_RETRIES),
    timeoutMinutes: wholeIn(value.timeoutMinutes, `${where}.timeoutMinutes`, 1, STAGE_MINUTES_MAX, kind === "command" || kind === "action" ? DEFAULT_COMMAND_MINUTES : kind === "workflow" || kind === "request" ? STAGE_MINUTES_MAX : DEFAULT_SESSION_MINUTES),
    to: readTo(value.to, `${where}.to`, kind),
    ...readOnlyOf(value.readOnly, where, session),
    ...presetOf(value.preset, where, session, known),
    ...value.partOf === void 0 || value.partOf === null ? {} : { partOf: boundedText(value.partOf, `${where}.partOf`, 40, true) },
    ...formOf(value.form, where, kind),
    ...cardOf(value.card, where, kind),
    ...value.requires === void 0 || value.requires === null ? {} : { requires: boundedText(value.requires, `${where}.requires`, 40, true) },
    ...secretsOf(value.secrets, where, kind),
    ...artifactsOf(value.artifacts, where, kind),
    ...successfulExitsOf(value.endSuccessfullyOn, where, kind)
  };
}
function successfulExitsOf(value, where, kind) {
  if (value === void 0 || value === null) return {};
  const at = `${where}.endSuccessfullyOn`;
  if (kind !== "command") return fail5(at, "only a command stage has exit codes.");
  if (!Array.isArray(value)) return fail5(at, "give a list of exit codes.");
  const codes = /* @__PURE__ */ new Set();
  for (const [i, code] of value.entries()) {
    if (!Number.isInteger(code) || code < 1 || code > 125) return fail5(`${at}[${i}]`, "give an integer from 1 to 125. Exit 0 follows the pass way. Codes 126 and above are excluded because shells use them for execution errors and signals.");
    if (codes.has(code)) return fail5(`${at}[${i}]`, "give each exit code only once.");
    codes.add(code);
  }
  return codes.size ? { endSuccessfullyOn: [...codes] } : {};
}
function artifactsOf(value, where, kind) {
  if (value === void 0 || value === null) return {};
  const at = `${where}.artifacts`;
  if (kind !== "command") return fail5(at, "only a command stage is given artifacts; a session stage reads what it wants with artifact_read.");
  const read2 = commandArtifactsOf(value);
  if ("problem" in read2) return fail5(read2.at === void 0 ? at : `${at}.${read2.at}`, read2.problem);
  return read2.names.length ? { artifacts: read2.names } : {};
}
function secretsOf(value, where, kind) {
  if (value === void 0 || value === null) return {};
  const at = `${where}.secrets`;
  if (kind !== "command") return fail5(at, "only a command stage is given Vault secrets.");
  if (!obj5(value)) return fail5(at, 'write it as { "ENV_NAME": "Vault secret key" }.');
  const entries = Object.entries(value);
  if (entries.length === 0) return {};
  if (entries.length > COMMAND_SECRETS_MAX) return fail5(at, `at most ${COMMAND_SECRETS_MAX} secrets on one stage.`);
  const secrets = {};
  for (const [env2, key] of entries) {
    const envProblem = envNameProblem(env2);
    if (envProblem) fail5(`${at}.${env2}`, envProblem);
    if (typeof key !== "string") fail5(`${at}.${env2}`, "name the Vault secret key as text.");
    const keyProblem = vaultKeyProblem(key);
    if (keyProblem) fail5(`${at}.${env2}`, keyProblem);
    secrets[env2] = key;
  }
  return { secrets };
}
function cardOf(value, where, kind) {
  if (value === void 0 || value === null) return {};
  const at = `${where}.card`;
  if (!obj5(value)) return fail5(at, 'write it as { "template" } or { "compose": true } (with "from" on a gate).');
  const extra = Object.keys(value).find((k) => !["template", "compose", "from", "expiresMinutes"].includes(k));
  if (extra) fail5(`${at}.${extra}`, "a stage's card takes template or compose, from and expiresMinutes.");
  const named = value.template === void 0 || value.template === null ? void 0 : boundedText(value.template, `${at}.template`, 40, true);
  const template = named ? { template: named } : {};
  if (kind === "gate") {
    if (value.compose !== void 0) fail5(`${at}.compose`, 'a gate shows the card its "from" stage composed: give "compose" to that stage.');
    const from = boundedText(value.from, `${at}.from`, 40, true);
    const expires = value.expiresMinutes === void 0 || value.expiresMinutes === null ? void 0 : wholeIn(value.expiresMinutes, `${at}.expiresMinutes`, 1, CARD_EXPIRES_MINUTES_MAX, 60);
    return { card: { ...template, from, ...expires !== void 0 ? { expiresMinutes: expires } : {} } };
  }
  if (kind !== "role" && kind !== "agent") return fail5(at, "only a role or agent stage reports a card, and only a gate shows one for a decision.");
  if (value.from !== void 0) fail5(`${at}.from`, "only a gate shows another stage's card.");
  if (value.expiresMinutes !== void 0) fail5(`${at}.expiresMinutes`, "only a gate's card expires.");
  if (value.compose === void 0 || value.compose === null) {
    if (!named) fail5(`${at}.template`, 'name the card template it reports, or write "compose": true for a card it builds when it reports.');
    return { card: { template: named } };
  }
  if (named) fail5(`${at}.compose`, "a stage reports a template's card or composes its own, not both.");
  const rule = parseCompose(value.compose, `${at}.compose`);
  if (!rule.ok) throw new Problem3(rule.problem, rule.path);
  return { card: { compose: rule.value } };
}
function readCards(raw, stages, known) {
  let own = {};
  if (raw !== void 0 && raw !== null) {
    const read2 = parseTemplates(raw, "cards");
    if (!read2.ok) throw new Problem3(read2.problem, read2.path);
    own = read2.value;
  }
  const used = {};
  for (const [id, stage] of Object.entries(stages)) {
    const at = `stages.${id}`;
    if (stage.card && (stage.card.compose || stage.card.from !== void 0 && stage.card.template === void 0)) {
      checkComposed(id, stage, stages);
    } else if (stage.card) {
      const name = stage.card.template;
      const template = known.cards?.[name] ?? own[name];
      if (!template) fail5(`${at}.card.template`, `there is no card template "${name}". ${[...Object.keys(own), ...Object.keys(known.cards ?? {})].length > 0 ? `The templates are: ${[.../* @__PURE__ */ new Set([...Object.keys(own), ...Object.keys(known.cards ?? {})])].join(", ")}.` : `Define it in the workflow's "cards" or the factory's card library.`}`);
      used[name] = template;
      stage.to.forEach((t, i) => {
        if (t.decision?.operation !== void 0 || t.decision?.require !== void 0) fail5(`${at}.to[${i}].decision.${t.decision.operation !== void 0 ? "operation" : "require"}`, "only a gate showing a composed card offers operations; a template's card offers its ways as they are.");
      });
      if (stage.card.from !== void 0) {
        const source = stages[stage.card.from];
        if (!source) fail5(`${at}.card.from`, `there is no stage "${stage.card.from}".`);
        if (!isSessionStage(source)) fail5(`${at}.card.from`, `"${stage.card.from}" is not a role or agent stage, so it reports no card.`);
        if (source.card?.template !== name) fail5(`${at}.card.from`, `"${stage.card.from}" does not report the card "${name}": give it "card": { "template": "${name}" }.`);
        const ways = stage.to;
        const missing = ways.findIndex((t) => !t.decision);
        if (missing >= 0) fail5(`${at}.to[${missing}].decision`, 'every way of a card gate says what it decides: { "role": "approve" | "revise" | "decline" }.');
        if (ways.every((t) => t.decision.role === "approve")) fail5(`${at}.to`, "a card gate offers at least one way that does not approve.");
      }
    } else {
      stage.to.forEach((t, i) => {
        if (t.decision) fail5(`${at}.to[${i}].decision`, 'only a gate that shows a card ("card": { "template", "from" }) has decisions.');
      });
    }
    if (stage.requires !== void 0) {
      const gate = stages[stage.requires];
      if (!gate) fail5(`${at}.requires`, `there is no stage "${stage.requires}".`);
      if (stage.requires === id) fail5(`${at}.requires`, "a stage cannot require its own approval.");
      if (stageKind(gate.does) !== "gate" || !gate.card) fail5(`${at}.requires`, `"${stage.requires}" is not a gate that shows a card.`);
      if (!gate.to.some((t) => t.decision?.role === "approve")) fail5(`${at}.requires`, `"${stage.requires}" has no way that approves.`);
    }
  }
  const all = { ...Object.fromEntries(Object.entries(own).filter(([name]) => !known.cards?.[name])), ...used };
  return Object.keys(all).length > 0 ? all : void 0;
}
function checkComposed(id, stage, stages) {
  const at = `stages.${id}`;
  if (stage.card.compose) {
    stage.to.forEach((t, i) => {
      if (t.decision) fail5(`${at}.to[${i}].decision`, 'only a gate that shows a card ("card": { "from" }) has decisions.');
    });
    return;
  }
  const from = stage.card.from;
  const source = stages[from];
  if (!source) fail5(`${at}.card.from`, `there is no stage "${from}".`);
  if (!isSessionStage(source)) fail5(`${at}.card.from`, `"${from}" is not a role or agent stage, so it reports no card.`);
  if (!source.card?.compose) fail5(`${at}.card.from`, `"${from}" does not compose a card: give it "card": { "compose": true }, or name the template both show.`);
  const ways = stage.to;
  const missing = ways.findIndex((t) => !t.decision);
  if (missing >= 0) fail5(`${at}.to[${missing}].decision`, 'every way of a card gate says what it decides: { "role": "approve" | "revise" | "decline" }.');
  if (ways.every((t) => t.decision.role === "approve")) fail5(`${at}.to`, "a card gate offers at least one way that does not approve.");
  const seen = /* @__PURE__ */ new Map();
  ways.forEach((t, i) => {
    const op = t.decision.operation ?? t.stage;
    if (seen.has(op)) fail5(`${at}.to[${i}].decision.operation`, `the operation "${op}" is authorized twice here: each way authorizes its own.`);
    seen.set(op, i);
  });
}
function formOf(value, where, kind) {
  if (value === void 0 || value === null) return {};
  if (kind !== "gate") return fail5(`${where}.form`, "only a gate asks with a form.");
  const read2 = parseForm(value, `${where}.form`);
  if (!read2.ok) throw new Problem3(read2.problem, `${where}.form`);
  return { form: read2.fields };
}
function readOnlyOf(value, where, session) {
  if (value === void 0 || value === null || value === false) return {};
  if (value !== true) return fail5(`${where}.readOnly`, "write true, or leave it out.");
  if (!session) return fail5(`${where}.readOnly`, "only a role or agent stage runs read-only.");
  return { readOnly: true };
}
function presetOf(value, where, session, known) {
  if (value === void 0 || value === null) return {};
  const at = `${where}.preset`;
  if (typeof value !== "string") return fail5(at, "write it as text: the id of a preset in Settings \u2192 Models & roles \u2192 Who does what.");
  if (!session) return fail5(at, 'only a role or agent stage runs on a preset; leave "preset" out.');
  const named = boundedText(value, at, 80, false);
  if (!named) return {};
  if (known.lenient || !known.presets) return { preset: named };
  const found = known.presets.find((p) => p.id === named) ?? known.presets.find((p) => p.name.trim().toLowerCase() === named.toLowerCase());
  if (!found) return fail5(at, known.presets.length > 0 ? `there is no preset "${named}". The presets are: ${known.presets.map((p) => p.name).join(", ")}. Leave "preset" out to run on the agent's own runner (or the role's).` : `there is no preset "${named}": there are no presets yet. Leave "preset" out to run on the agent's own runner (or the role's).`);
  return { preset: found.id };
}
function readInputs(value, lenient) {
  if (value === void 0 || value === null) return [];
  if (!Array.isArray(value)) return lenient ? [] : fail5("inputs", INPUTS_MOVED);
  if (lenient) {
    return value.flatMap((raw) => {
      if (!obj5(raw) || raw.kind === "session" || raw.kind === "slack" || !WORKFLOW_INPUT_KINDS.includes(raw.kind) || holdsKey(JSON.stringify(raw))) return [];
      try {
        return [{ ...readInput(raw, "inputs") }];
      } catch {
        return [];
      }
    });
  }
  value.forEach((raw, i) => {
    if (!obj5(raw) || raw.kind !== "session" && raw.kind !== "slack") fail5(`inputs[${i}]`, INPUTS_MOVED);
  });
  return [];
}
function reachable(start, stages) {
  const seen = /* @__PURE__ */ new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    for (const t of stages[queue.shift()].to) if (t.stage !== END && !seen.has(t.stage)) seen.add(t.stage), queue.push(t.stage);
  }
  return seen;
}
function reachesEnd(stages) {
  const ends = /* @__PURE__ */ new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, stage] of Object.entries(stages)) {
      if (!ends.has(id) && stage.to.some((t) => t.stage === END || ends.has(t.stage))) ends.add(id), grew = true;
    }
  }
  return ends;
}
function checkGraph(start, stages) {
  for (const [id, stage] of Object.entries(stages)) {
    stage.to.forEach((t, i) => {
      if (t.stage !== END && !(t.stage in stages)) fail5(`stages.${id}.to[${i}].stage`, `there is no stage "${t.stage}". Name one of ${Object.keys(stages).join(", ")}, or "end".`);
    });
    if (stage.same !== null) {
      const other = stages[stage.same];
      if (!other) return fail5(`stages.${id}.same`, `there is no stage "${stage.same}".`);
      if (stage.same === id) fail5(`stages.${id}.same`, "a stage cannot carry on in its own session.");
      if (!isSessionStage(other)) fail5(`stages.${id}.same`, `"${stage.same}" is not a role or agent stage, so it has no session to carry on in.`);
      if (other.same !== null) fail5(`stages.${id}.same`, `"${stage.same}" itself carries on in "${other.same}": name "${other.same}".`);
    }
    if (stage.partOf !== void 0) {
      if (!(stage.partOf in stages)) fail5(`stages.${id}.partOf`, `there is no stage "${stage.partOf}".`);
      if (stage.partOf === id) fail5(`stages.${id}.partOf`, "a stage cannot be part of itself.");
    }
  }
  const from = reachable(start, stages);
  const unreached = Object.keys(stages).filter((id) => !from.has(id));
  if (unreached.length > 0) fail5(`stages.${unreached[0]}`, `no stage leads here from the start ("${start}").`);
  const ends = reachesEnd(stages);
  const stuck = Object.keys(stages).filter((id) => !ends.has(id));
  if (stuck.length > 0) fail5(`stages.${stuck[0]}.to`, "there is no way from this stage to the end.");
}
function checkChain(stages, known) {
  if (!known.self || !known.workflows) return;
  const byId = new Map(known.workflows.map((w) => [w.id, w]));
  for (const [id, stage] of Object.entries(stages)) {
    if (!("workflow" in stage.does)) continue;
    const way = wayBack(stage.does.workflow, known.self, byId);
    if (way) fail5(`stages.${id}.does.workflow`, `this would start a run that comes back to this workflow: ${[...way.map((w) => byId.get(w)?.name ?? w), "this workflow"].join(" \u2192 ")}. Loop back to one of its own stages instead.`);
  }
}
function wayBack(from, self, byId) {
  const queue = [[from]];
  const seen = /* @__PURE__ */ new Set([from]);
  while (queue.length > 0) {
    const way = queue.shift();
    const here = byId.get(way.at(-1));
    if (!here) continue;
    if (here.starts.includes(self)) return way;
    for (const next of here.starts) if (!seen.has(next)) seen.add(next), queue.push([...way, next]);
  }
  return null;
}
function read(raw, known) {
  let value = raw;
  if (typeof raw === "string") {
    if (raw.length > WORKFLOW_TEXT_MAX) fail5("the definition", `at most ${WORKFLOW_TEXT_MAX} characters.`);
    try {
      value = JSON.parse(raw);
    } catch (error) {
      fail5("the definition", `it is not JSON that can be read (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
  if (!obj5(value)) return fail5("the definition", "write it as one object: { name, project, on, start, stages, limits }.");
  const name = boundedText(value.name, "name", WORKFLOW_NAME_MAX, true);
  const project = boundedText(value.project ?? "all", "project", 300, true);
  if (value.on !== void 0 && !Array.isArray(value.on)) fail5("on", "list the computers that may run it, in order.");
  if (value.quiet !== void 0 && typeof value.quiet !== "boolean") fail5("quiet", "use true or false.");
  if (value.archiveOnSuccess !== void 0 && typeof value.archiveOnSuccess !== "boolean") fail5("archiveOnSuccess", "use true or false.");
  const keepProblem = value.keepFailedRunDays === void 0 ? null : failedRunKeepProblem(value.keepFailedRunDays);
  if (keepProblem) fail5("keepFailedRunDays", `${keepProblem} Leave it out to follow Settings \u2192 Git.`);
  const on = (value.on ?? []).map((c, i) => readComputer(c, `on[${i}]`, known));
  if (on.length > FACTORY_COMPUTERS_MAX) fail5("on", `at most ${FACTORY_COMPUTERS_MAX} computers.`);
  if (new Set(on).size !== on.length) fail5("on", "a computer is named twice.");
  const legacyInputs = readInputs(value.inputs, known.lenient === true);
  if (!obj5(value.stages) || Object.keys(value.stages).length === 0) return fail5("stages", "a workflow needs at least one stage.");
  const ids = Object.keys(value.stages);
  if (ids.length > WORKFLOW_STAGES_MAX) fail5("stages", `at most ${WORKFLOW_STAGES_MAX} stages (it has ${ids.length}).`);
  for (const id of ids) if (!STAGE_ID.test(id) || id === END) fail5(`stages.${id}`, `a stage's id is a letter then up to 39 letters, digits, - or _, and not "${END}".`);
  const stages = Object.fromEntries(ids.map((id) => [id, readStage(id, value.stages[id], known)]));
  const start = boundedText(value.start ?? ids[0], "start", 40, true);
  if (!(start in stages)) fail5("start", `there is no stage "${start}".`);
  checkGraph(start, stages);
  checkChain(stages, known);
  const cards = readCards(value.cards, stages, known);
  const options = value.options === void 0 || value.options === null ? void 0 : formRead(value.options, "options");
  readConditions(value.stages, stages, options ?? [], start);
  readStepTexts(stages, options ?? []);
  for (const [id, stage] of Object.entries(stages)) if (stage.readOnly && id !== start) fail5(`stages.${id}.readOnly`, "only the first stage runs read-only: the stages after it are sessions under it, in Auto.");
  const limits = obj5(value.limits) ? value.limits : {};
  if (value.limits !== void 0 && !obj5(value.limits)) fail5("limits", 'write { "stages", "minutes" }.');
  const workflow = {
    name,
    project,
    on,
    start,
    ...value.quiet === true ? { quiet: true } : {},
    ...value.archiveOnSuccess === true ? { archiveOnSuccess: true } : {},
    ...value.keepFailedRunDays !== void 0 ? { keepFailedRunDays: value.keepFailedRunDays } : {},
    ...options ? { options } : {},
    ...cards ? { cards } : {},
    stages: ordered(start, stages),
    limits: {
      stages: wholeIn(limits.stages, "limits.stages", 1, LIMIT_STAGES_MAX, DEFAULT_LIMIT_STAGES),
      minutes: wholeIn(limits.minutes, "limits.minutes", 1, LIMIT_MINUTES_MAX, DEFAULT_LIMIT_MINUTES)
    }
  };
  return { workflow, legacyInputs };
}
function readComputer(value, where, known) {
  if (!known.computers) return boundedText(value, where, known.lenient ? COMPUTER_LABEL_MAX : COMPUTER_REF_MAX, true);
  const found = computerIdOf(boundedText(value, where, COMPUTER_LABEL_MAX, true), known.computers, known.keptComputers);
  if ("problem" in found) return fail5(where, found.problem);
  return found.id.length > COMPUTER_REF_MAX ? fail5(where, `at most ${COMPUTER_REF_MAX} characters.`) : found.id;
}
function formRead(value, where) {
  const read2 = parseForm(value, where);
  if (!read2.ok) throw new Problem3(read2.problem, where);
  return read2.fields;
}
function fieldScopeOf(def) {
  const scope = /* @__PURE__ */ new Map();
  for (const f of def.options ?? []) scope.set(f.id, f);
  for (const [id, stage] of Object.entries(def.stages)) {
    for (const f of stage.form ?? []) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
    if (isSessionStage(stage)) for (const f of STAGE_OUTCOME_FIELDS) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
    for (const f of stepFields(stage.does)) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
  }
  return scope;
}
var ownRefs = (id, stage) => [...(stage.form ?? []).map((f) => `${id}.${f.id}`), ...isSessionStage(stage) ? STAGE_OUTCOME_FIELDS.map((f) => `${id}.${f.id}`) : [], ...stepFields(stage.does).map((f) => `${id}.${f.id}`)];
function readConditions(raw, stages, options, start) {
  const scope = fieldScopeOf({ options: [...options], stages });
  for (const [id, stage] of Object.entries(stages)) {
    const rawStage = raw[id];
    const own = ownRefs(id, stage);
    if (rawStage.only !== void 0 && rawStage.only !== null) {
      const read2 = parseCondition(rawStage.only, `stages.${id}.only`, scope);
      if (!read2.ok) throw new Problem3(read2.problem, `stages.${id}.only`);
      const self = refsOf(read2.condition).find((r) => own.includes(r));
      if (self) fail5(`stages.${id}.only`, `"${self}" is this stage's own answer, which is given only once it is entered.`);
      stage.only = read2.condition;
    }
    const rawTo = rawStage.to;
    stage.to.forEach((t, i) => {
      const value = rawTo[i].if;
      if (value === void 0 || value === null) return;
      const read2 = parseCondition(value, `stages.${id}.to[${i}].if`, scope);
      if (!read2.ok) throw new Problem3(read2.problem, `stages.${id}.to[${i}].if`);
      const self = isSessionStage(stage) ? refsOf(read2.condition).find((r) => own.includes(r)) : void 0;
      if (self) fail5(`stages.${id}.to[${i}].if`, `"${self}" is what this stage comes to, which is known only once it has chosen its way.`);
      const onCard = isCardGate(stage) ? refsOf(read2.condition).find((r) => own.includes(r)) : void 0;
      if (onCard) fail5(`stages.${id}.to[${i}].if`, `"${onCard}" is answered on this card, and a card gate's decisions are fixed when it is raised: a way cannot depend on it.`);
      t.if = read2.condition;
    });
    if (isCardGate(stage) && picksOwnWay(stage)) fail5(`stages.${id}.form`, "a card gate is decided by its decisions, so its ways take no condition that picks one.");
    if (isCardGate(stage) && !stage.to.some((t) => t.decision && t.decision.role !== "approve" && t.if === void 0)) fail5(`stages.${id}.to`, 'a card gate keeps at least one way that does not approve (revise or decline) with no "if", so the card can always be sent back or declined when it cannot be approved.');
  }
  const checked = Object.fromEntries(Object.entries(stages).map(([id, s]) => {
    const kind = stageKind(s.does);
    return [id, { kind: kind === "role" || kind === "agent" ? "session" : kind === "workflow" || kind === "request" ? "action" : kind, ...s.only ? { only: s.only } : {}, to: s.to, picksOwnWay: picksOwnWay(s) }];
  }));
  const always = new Set([...scope.entries()].filter(([, f]) => f.required || f.default !== void 0).map(([ref]) => ref));
  const problem = strandedDetail(start, checked, scope, always);
  if (problem) throw new Problem3(problem.message, problem.path);
}
function readStepTexts(stages, options) {
  const scope = fieldScopeOf({ options: [...options], stages });
  const ids = new Set(Object.keys(stages));
  const savers = new Set(Object.entries(stages).filter(([, s]) => isSessionStage(s) || stageKind(s.does) === "command").map(([id]) => id));
  for (const [id, stage] of Object.entries(stages)) {
    for (const { where, text: text2 } of stepTexts(stage.does, stage.prompt, `stages.${id}`)) {
      const problem = textRefsProblem(text2, ids, scope, savers);
      if (problem) fail5(where, problem);
    }
  }
}
var isCardGate = (stage) => stageKind(stage.does) === "gate" && stage.card?.from !== void 0;
var picksOwnWay = (stage) => stageKind(stage.does) === "gate" && !!stage.form && stage.to.every((t) => t.if !== void 0);
function ordered(start, stages) {
  const order = [start];
  for (let i = 0; i < order.length; i++) for (const t of stages[order[i]].to) if (t.stage !== END && !order.includes(t.stage)) order.push(t.stage);
  return Object.fromEntries(order.map((id) => [id, stages[id]]));
}
function parseWorkflow(raw, known) {
  try {
    return { ok: true, ...read(raw, known) };
  } catch (error) {
    if (error instanceof Problem3) return { ok: false, problem: error.message, path: error.path };
    throw error;
  }
}
var parseStoredWorkflow = memoByText((text2) => deepFrozen(parseWorkflow(text2, STORED)), { chars: 16e6 });
var doesOut = (s) => "gate" in s.does && s.card?.from !== void 0 ? { gate: "card" } : s.does;
var stageOut = (s) => ({
  name: s.name,
  does: doesOut(s),
  ...s.prompt ? { prompt: s.prompt } : {},
  same: s.same,
  retries: s.retries,
  timeoutMinutes: s.timeoutMinutes,
  to: s.to.map((t) => ({ stage: t.stage, when: t.when, ...t.on ? { on: t.on } : {}, ...t.as ? { as: t.as } : {}, ...t.if ? { if: conditionJson(t.if) } : {}, ...t.decision ? { decision: t.decision } : {} })),
  ...s.readOnly ? { readOnly: true } : {},
  ...s.preset ? { preset: s.preset } : {},
  ...s.partOf ? { partOf: s.partOf } : {},
  ...s.only ? { only: conditionJson(s.only) } : {},
  ...s.form ? { form: s.form } : {},
  ...s.card ? { card: s.card } : {},
  ...s.requires ? { requires: s.requires } : {},
  ...s.secrets ? { secrets: s.secrets } : {},
  ...s.artifacts ? { artifacts: s.artifacts } : {},
  ...s.endSuccessfullyOn ? { endSuccessfullyOn: s.endSuccessfullyOn } : {}
});
function workflowText(f) {
  const known = storedTexts.get(f);
  if (known !== void 0) return known;
  const text2 = writtenText(f);
  if (Object.isFrozen(f)) storedTexts.set(f, text2);
  return text2;
}
var storedTexts = /* @__PURE__ */ new WeakMap();
function writtenText(f) {
  return JSON.stringify(
    {
      name: f.name,
      project: f.project,
      on: f.on,
      start: f.start,
      ...f.quiet ? { quiet: true } : {},
      ...f.archiveOnSuccess ? { archiveOnSuccess: true } : {},
      ...f.keepFailedRunDays !== void 0 ? { keepFailedRunDays: f.keepFailedRunDays } : {},
      ...f.options ? { options: f.options } : {},
      ...f.cards ? { cards: f.cards } : {},
      stages: Object.fromEntries(Object.entries(f.stages).map(([id, s]) => [id, stageOut(s)])),
      limits: { stages: f.limits.stages, minutes: f.limits.minutes }
    },
    null,
    2
  );
}
export {
  STORED,
  parseWorkflow,
  workflowText
};
