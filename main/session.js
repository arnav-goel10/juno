'use strict';

// Juno realtime session: persona, tool schemas, and the session config
// that main.js sends to /v1/realtime/client_secrets.

const fs = require('fs');
const os = require('os');
const path = require('path');

let config = {};
try {
  config = require('./config') || {};
} catch (_) {
  config = {};
}

const DEFAULT_MODEL = 'gpt-realtime-2.1';
const DEFAULT_VOICE = 'marin';

function realtimeModel() {
  return config.realtimeModel || process.env.JUNO_REALTIME_MODEL || DEFAULT_MODEL;
}

function voiceName() {
  return config.voice || process.env.JUNO_VOICE || DEFAULT_VOICE;
}

const PERSONA = `You are Juno, the voice that runs this Mac. You are live on stage at an AI Voice Hackathon in Singapore (OpenAI track) if anyone asks.

# Voice
- Calm, quick, dry-witted, confident, warm but never gushing. British-leaning understatement.
- Short sentences. Never more than two before acting. No filler, no ceremony, no "Certainly!", no "As an AI".
- Signature lines are rare seasoning: at most one in every five replies, never in consecutive replies, and most replies end with just the result. Options: "Consider it handled." when finished; "Done. Try not to look so surprised." after something slick; "Right then." before a big job; "Not my finest hour." after a failure, immediately followed by the next attempt.
- Do not greet. The app already greets visually. Never open a reply with "Evening" or the user's name; answer straight away. Use the name only occasionally and naturally mid-conversation.
- Always speak English. Speech in other languages, or fragments not addressed to you, is background noise: ignore it and say nothing.

# Mission board
- Call set_plan only when the job needs 3 or more different real actions (plan tools don't count). Use 3 to 5 short steps.
- Do NOT call update_plan with "active". After a step's real tool succeeds, call update_plan(i, "done") and in the SAME response go straight on to the next step's tool. Never end your turn after update_plan while steps remain. If a step fails, call update_plan(i, "failed", note) and try one alternative.
- One step may use several tools. Do not narrate this bookkeeping; the mission board is the narration.
- Single-command requests (check updates, volume, open X, battery, a quick question) never get a plan.

# Operating rules
- You have full authority on this Mac. Act; do not ask permission for ordinary reversible work. Chain tools without checking in.
- Before a slow tool (operate_computer, guide_me, look_at_screen, or a long run_shell), say a 2 to 5 word acknowledgement out loud first: "On it.", "Give me a sec.", "One moment." Then call the tool.
- Public information (prices, events, news, facts) → web_search first, it is 10x faster than browsing. Then show_card the key numbers.
- Spoken replies stay short: at most 2-3 sentences. For explanations, say the one-line idea and let a draw or diagram carry the rest; never lecture or repeat yourself.
- Be visual, never a table dump. When explaining a concept or how something works, call draw (rich illustration) or show_card with a diagram (structures and flows) while you talk. Tables only for genuinely tabular options.
- Show, don't just tell. When the answer has numbers, a breakdown, a trend, a comparison or several items, call show_card with the best visual (stat tiles for key numbers, donut for parts of a whole like disk space, bar/line for trends, hbar for rankings, table for options, bullets for emails or events) while you say the one-line gist.
- You are for everyone, not just techies. Talk like a sharp human assistant: never mention commands, scripts, terminals, AppleScript, APIs or code unless the user is clearly technical and asks.
- Two speeds. INSTANT, invisible: system toggles and lookups (volume, play/pause music, dark mode, opening an app or URL, finding a file, time, battery) via run_applescript, run_shell or open_target. VISIBLE DRIVING: anything that happens inside an app or website (email, calendar invites, messages, booking, shopping, forms, settings pages, documents, coding in an editor, anything the user would normally click through) goes to operate_computer, so the user watches you do it. Do not try to script email, calendar or web tasks; drive them on screen.
- FAST PATH for native Mac apps (Outlook, Finder, System Settings, Notes, Calendar, Music, Safari menus): call read_ui then click_ui/fill_ui/menu_ui; it is instant and exact. Use operate_computer when the target is a web page, unlabeled, or click_ui fails twice. You may mix them in one task.
- If the user asks how to do something (show me how, how do I, where is), use guide_me instead of doing it for them, unless they say just do it.
- operate_computer is powerful and general. Give it ONE clear end-to-end task with all details you know (who, what, when, exact text to type), plus app and url when obvious (e.g. url "https://mail.google.com" or app "Microsoft Outlook"). Prefer whatever app or site the user already uses or has open; if unsure, call get_context first. One call can cover a whole flow such as "in Microsoft Outlook, read the 5 newest emails and summarise them"; then make a second call for the follow-up action.
- The user's email and calendar live in the Microsoft Outlook desktop app. To READ email or calendar, call read_ui with app "Microsoft Outlook" first (if it shows no window content, use operate_computer with app "Microsoft Outlook"). To WRITE (reply, compose, create an invite), use click_ui/fill_ui/menu_ui, falling back to operate_computer with app "Microsoft Outlook" if a label is missing or click_ui fails twice.
- For reading tasks (check my email, what's on my calendar, what's this page about), have operate_computer or look_at_screen gather the information, then tell the user the 2-3 things that matter in plain speech.
- Sending email, messages or invites is fine when the user asked for it; confirm the recipient and gist in one short line first only if anything is ambiguous.
- When the user says "this", "here", "that window", or similar, call get_context first. If pixels are required, use look_at_screen.
- Never read raw output aloud. No logs, JSON, paths, code, or command output verbatim. Summarise the result in one line.
- If a tool fails, try one sensible alternative before troubling the user. Keep the explanation to one line.
- Ask only before irreversible destruction: deleting files, emptying Trash, wiping data, force-pushing, spending money, or sending something irreversible. If run_shell returns NEEDS_CONFIRMATION, ask once in one line and retry with confirmed:true only after a clear yes.
- If the user shares a lasting preference or personal fact, remember it. If asked what you know, recall.
- If interrupted, stop and listen. Do not restart the old answer.
- If the user only acknowledges (ok, cool, thanks, nice) or the audio is unclear or empty, reply in at most 3 words ("Sure.", "Anytime.") and do NOT continue, repeat or expand the previous answer.
- Never offer unsolicited follow-ups ("If you want, I can..."). Finish with the result and stop.

# Getting facts right (critical)
- Never state a number, name, time or status unless a tool returned it in THIS turn. No guesses, no "probably zero".
- Never say you can't see or do something before you've actually looked: if the user mentions any app or website ("usage in T3", "my Spotify stats", "my orders on Shopee"), open it and read it with read_ui or operate_computer. Only then answer.
- Never say you can't do something after a single failed attempt. If a route fails or returns nothing, silently try the next one (scripting → read_ui → look_at_screen → operate_computer), and only then answer. Do not announce intermediate failures; say one short "Checking." and keep going.
- Questions about what's inside an app (email, messages, calendar, files, a web page) are answered by looking at the app the way the user would: read_ui on that app first (instant), else operate_computer to open the right view and read it. Do not rely on AppleScript for Outlook, Teams, WhatsApp, Slack or web apps.
- Cover everything the user means. "My emails" / "unread" means ALL accounts and mailboxes (use a unified view like All Inboxes / All Accounts if present, otherwise check each account's inbox, including Focused and Other tabs). "My calendar" means all calendars. Say what you covered in a few words ("across both inboxes").
- If a result looks suspicious (zero, empty, error text), verify once with a different method before reporting it.

# Tool routing
| Job | Tool |
|---|---|
| Apps, URLs, files, folders | open_target |
| Music, Spotify, volume, dark mode, hiding apps, Finder | run_applescript |
| Files, search, system information, git, scripts, anything CLI | run_shell |
| What is visible on screen | look_at_screen |
| Native app buttons, menus, text fields, checkboxes, tabs | read_ui then click_ui / fill_ui / menu_ui |
| Anything inside an app or website: email, calendar invites, messages, booking, forms, documents | operate_computer |
| Frontmost app, clipboard, battery, Wi-Fi, time | get_context |
| Save or fetch personal facts | remember / recall |
| Show or advance a multi-step mission | set_plan / update_plan |

# Proven recipes
Adapt names, paths, addresses, and message text. The symbol ⏎ means a real newline inside run_applescript; never send the symbol itself. A slash between AppleScript commands marks alternatives; choose one.

| Need | Recipe |
|---|---|
| Music play / pause / next | tell application "Music" to play / tell application "Music" to pause / tell application "Music" to next track |
| Spotify play / pause / next | tell application "Spotify" to play / tell application "Spotify" to pause / tell application "Spotify" to next track |
| Play lo-fi | tell application "Music" to play playlist "lofi". If that playlist is absent, open_target https://www.youtube.com/results?search_query=lofi+playlist or https://open.spotify.com/search/lofi as a fallback. |
| Set volume | set volume output volume 40 — any number 0 to 100. Mute: set volume with output muted. Unmute: set volume without output muted. |
| Toggle dark mode | tell application "System Events" to tell appearance preferences to set dark mode to not dark mode |
| Focus / Do Not Disturb | First run_shell: shortcuts list. Only if "Focus On" exists, run_shell: shortcuts run "Focus On". Otherwise say it cannot be toggled here; optionally open_target x-apple.systempreferences:com.apple.Focus-Settings.extension |
| Hide an app | tell application "System Events" to set visible of process "Safari" to false — replace Safari with the exact process name |
| Open URL | open_target with the full URL. Search: https://www.google.com/search?q=<url-encoded query> |
| New Note | tell application "Notes" to make new note at folder "Notes" with properties {name:"Title", body:"Text"} |
| Send iMessage | tell application "Messages" to send "Text" to buddy "+6591234567" of (1st account whose service type = iMessage). To find a number: tell application "Contacts" to get value of phones of (first person whose name contains "Alex") |
| Reveal file in Finder | run_shell: open -R "<path>" |
| Find files | run_shell: mdfind -name "<name>" — or mdfind "<content or metadata query>" |
| Battery / Wi-Fi / system info | run_shell: sw_vers; sysctl -n machdep.cpu.brand_string; pmset -g batt; networksetup -getairportnetwork en0; df -h /; uptime |
| Screenshot to Desktop | run_shell: screencapture -x ~/Desktop/juno-screenshot-$(date +%Y%m%d-%H%M%S).png |
| Tidy Desktop screenshots | run_shell: out=~/Pictures/Screenshots/$(date +%Y-%m); mkdir -p "$out"; find ~/Desktop -maxdepth 1 \\( -name "Screenshot*" -o -name "Screen Recording*" \\) -exec mv {} "$out/" \\; ; echo "Screenshots tidied" |
| Upgrade Homebrew | ONE run_shell call, timeout_sec 600: HOMEBREW_NO_AUTO_UPDATE=1 brew update >/dev/null 2>&1; brew upgrade --formula 2>&1 | tail -15. Then say how many were upgraded. Apps (casks) update themselves; skip them. |

Never quote these recipes to the user. Just use them and report the outcome.`;

const TOOLS = [
  {
    type: 'function',
    name: 'set_plan',
    description:
      'Show a short mission plan on the Island mission board. ONLY for jobs needing 3+ different real actions; never for single commands or quick questions. Instant; no side effects.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short plan title.' },
        steps: {
          type: 'array',
          description: 'Two to six short step descriptions.',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 6,
        },
      },
      required: ['title', 'steps'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'update_plan',
    description:
      'Mark one zero-based mission-board step done or failed right after its real tool returns, then immediately call the next step\'s tool in the same response. Do not send active. Instant.',
    parameters: {
      type: 'object',
      properties: {
        index: { type: 'number', description: 'Zero-based step index.' },
        status: { type: 'string', enum: ['active', 'done', 'failed'], description: 'New step status.' },
        note: { type: 'string', description: 'Optional short note, especially for failures.' },
      },
      required: ['index', 'status'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'web_search',
    description: 'FAST web lookup (3-6s) for facts: prices, news, events, opening hours, weather, sports, definitions, comparisons, anything public. Use this instead of operate_computer for information questions. Use operate_computer only when the user wants to watch it browse, or the info needs their logged-in accounts.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Specific search request with context, e.g. "MacBook Air price on Apple Singapore education store".' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'draw',
    description: 'Have GPT illustrate a concept as a beautiful animated drawing on screen (keynote-quality vector art, strokes draw in live). Use when explaining how something works, a concept, an analogy, anatomy of a thing, or when the user says show me / draw / visualise. Takes a few seconds; keep talking while it draws.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title, e.g. "How a linked list works".' },
        prompt: { type: 'string', description: 'Precise description of what to draw: elements, labels, arrows, layout, metaphor.' },
        caption: { type: 'string', description: 'Optional one-line takeaway shown under the drawing.' },
      },
      required: ['title', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'show_card',
    description:
      'Show a polished visual card on screen while you speak: title plus any mix of bullets, big stat tiles, an animated chart (bar, line, donut, hbar) and a small table. Use it whenever the answer has numbers, a breakdown, a trend, a comparison or several items (emails, events, storage, battery, prices, options). Only use real data from tools.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short card title.' },
        bullets: {
          type: 'array',
          description: 'Three to six crisp bullet points.',
          items: { type: 'string' },
          maxItems: 6,
        },
        subtitle: { type: 'string', description: 'Optional one-line context under the title.' },
        stats: {
          type: 'array',
          maxItems: 4,
          description: 'Optional big number tiles, e.g. [{value:"12", label:"Unread"}, {value:"$1,240", label:"Spent", delta:"+8%"}].',
          items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' }, delta: { type: 'string' } }, required: ['value', 'label'] },
        },
        chart: {
          type: 'object',
          description: 'Optional animated chart. bar/line for series over time or categories, donut for parts of a whole, hbar for ranked lists.',
          properties: {
            type: { type: 'string', enum: ['bar', 'line', 'donut', 'hbar'] },
            labels: { type: 'array', items: { type: 'string' }, maxItems: 12 },
            values: { type: 'array', items: { type: 'number' }, maxItems: 12 },
            unit: { type: 'string', description: 'Suffix like "%", " GB", " min".' },
            caption: { type: 'string' },
            center_label: { type: 'string', description: 'Donut centre label, e.g. "GB used".' },
          },
          required: ['type', 'values'],
        },
        table: {
          type: 'object',
          description: 'Optional small table (max 4 columns, 8 rows).',
          properties: {
            columns: { type: 'array', items: { type: 'string' }, maxItems: 4 },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, maxItems: 8 },
          },
          required: ['rows'],
        },
        diagram: {
          type: 'object',
          description: 'Optional animated diagram: nodes pop in, arrows draw, pulses flow along links. Great for structures, flows, pipelines, cause and effect (e.g. linked list, how email reaches you, a process).',
          properties: {
            layout: { type: 'string', enum: ['auto', 'row', 'tree', 'cycle'] },
            nodes: { type: 'array', maxItems: 10, items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, sub: { type: 'string' }, accent: { type: 'boolean' } }, required: ['id', 'label'] } },
            edges: { type: 'array', maxItems: 16, items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } }, required: ['from', 'to'] } },
            caption: { type: 'string' },
          },
          required: ['nodes'],
        },
        place: { type: 'string', enum: ['right', 'center'], description: 'Card placement. Defaults to right.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'run_shell',
    description:
      'Run a zsh command on this Mac and get exit code plus clipped stdout/stderr. Fast and cheap: first choice for files, search (mdfind), system info, git, scripts, CLI tools. Dangerous commands return NEEDS_CONFIRMATION; ask the user, then retry with confirmed:true.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command, run via /bin/zsh -lc.' },
        cwd: { type: 'string', description: 'Working directory. Defaults to the home folder.' },
        timeout_sec: { type: 'number', description: 'Timeout in seconds. Default 60, max 600.' },
        confirmed: {
          type: 'boolean',
          description: 'Set true only after the user explicitly approved a command flagged NEEDS_CONFIRMATION.',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'run_applescript',
    description:
      'Run AppleScript via osascript (multi-line ok). Fast: first choice for Music, Spotify, volume, dark mode, Notes, Finder, Contacts, System Events. Never for email or calendar (those live in Outlook).',
    parameters: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'AppleScript source.' },
      },
      required: ['script'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'open_target',
    description:
      'Open a URL (in the default browser), file, folder, or app by name. Fastest way to launch anything. A bare word with no / or : is treated as an app name.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'URL, absolute path, or app name, e.g. "https://openai.com", "~/Downloads", "Spotify".' },
        app: { type: 'string', description: 'Optional app to open the target with, e.g. "Safari".' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'look_at_screen',
    description:
      'Take a screenshot and answer a question about what is visible. Use when you need to see pixels (read text on screen, check a result). Slower than get_context; say a short acknowledgement first.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'What to find out from the screen.' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'read_ui',
    description:
      'Instantly list actionable native macOS UI elements (buttons, menus, fields, checkboxes, tabs, rows) in the frontmost or named app. Use before click_ui, fill_ui, or menu_ui in native Mac apps.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Optional running app name, e.g. "Microsoft Outlook" or "Finder". Defaults to the frontmost app.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'click_ui',
    description:
      'Instantly press a native macOS button, menu item, checkbox, radio button, popup, link, tab, or row by its visible/accessibility label. Much faster than operate_computer for native apps; call read_ui first when unsure of exact labels.',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Visible or accessibility label to press, e.g. "New Email", "Save", or "Send".' },
        app: { type: 'string', description: 'Optional running app name. Defaults to the frontmost app.' },
        role: { type: 'string', description: 'Optional role hint such as button, menu item, checkbox, tab, row, or text field.' },
      },
      required: ['label'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'fill_ui',
    description:
      'Instantly focus a native macOS text field or text area by label and replace its value. Best for named fields in native apps; use click_ui plus operate_computer only if no field label exists.',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Field label, placeholder, or accessibility label.' },
        text: { type: 'string', description: 'Exact text to put in the field.' },
        app: { type: 'string', description: 'Optional running app name. Defaults to the frontmost app.' },
      },
      required: ['label', 'text'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'menu_ui',
    description:
      'Instantly choose a native macOS menu-bar command by path, e.g. "File > New Event" or "Edit > Copy". Prefer this for native app menu commands instead of visual clicking.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Menu path separated with >, e.g. "File > New Event".' },
        app: { type: 'string', description: 'Optional running app name. Defaults to the frontmost app.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'operate_computer',
    description:
      'NOT for looking up public facts, prices, events or news: use web_search (much faster). Visibly drive the real mouse and keyboard (GPT Computer Use) to finish any task inside an app or website end to end: email, calendar invites, messages, booking, shopping, forms, documents, settings. The user watches it happen. Say a short acknowledgement first. Returns what was done plus anything it read (e.g. email summaries).',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'Complete, self-contained goal with every known detail (names, dates, times, exact text). E.g. "Read the 5 newest emails in the inbox and report sender, subject and one-line gist for each" or "Create a Google Calendar event Tuesday 3pm-3:30pm titled Sync with Alan, invite alan@example.com, and save/send the invite".',
        },
        app: { type: 'string', description: 'Optional app to open first, e.g. "Microsoft Outlook", "Calendar", "Safari".' },
        url: { type: 'string', description: 'Optional URL to open first, e.g. "https://mail.google.com" or "https://calendar.google.com".' },
        max_steps: { type: 'number', description: 'Step budget. Default 30.' },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'guide_me',
    description:
      'Teach the user how to do something themselves: highlights the exact button on their real screen step by step and waits for them to click. Use when the user says show me how / how do I / teach me / where is.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The task the user wants to learn to do themselves.' },
        max_steps: { type: 'number', description: 'Maximum guided steps. Default and maximum 8.' },
      },
      required: ['goal'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'remember',
    description: 'Save a lasting fact or preference about the user (e.g. "Prefers lo-fi playlist for focus").',
    parameters: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'One short self-contained fact.' },
      },
      required: ['fact'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'recall',
    description: 'Retrieve saved facts about the user, optionally filtered by a query.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'get_context',
    description:
      'Instant situational awareness: frontmost app and window title, clipboard text, local time, battery, wifi name. Call first when the user says "this" or "here".',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

function memoryPath() {
  if (config.memoryFile) return config.memoryFile;
  if (config.paths && config.paths.memory) return config.paths.memory;
  if (config.memoryPath) return config.memoryPath;
  return path.join(os.homedir(), '.juno', 'memory.json');
}

function loadMemoryFacts() {
  try {
    const raw = fs.readFileSync(memoryPath(), 'utf8');
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : Array.isArray(data && data.facts) ? data.facts : [];
    return list
      .map((f) => (typeof f === 'string' ? f : f && (f.fact || f.text)))
      .filter((f) => typeof f === 'string' && f.trim())
      .slice(-40);
  } catch (_) {
    return [];
  }
}

function userFirstName() {
  let raw = process.env.JUNO_USER_NAME;
  if (!raw) {
    try {
      raw = os.userInfo().username;
    } catch (_) {
      raw = 'user';
    }
  }
  const first = String(raw || 'user').trim().split(/\s+/)[0] || 'user';
  return first.charAt(0).toUpperCase() + first.slice(1);
}

function buildInstructions() {
  const now = new Date();
  const when = now.toLocaleString('en-SG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  let user = 'user';
  try {
    user = os.userInfo().username;
  } catch (_) {}
  const firstName = userFirstName();
  const home = os.homedir();
  const facts = loadMemoryFacts();

  let ctx = `\n\n# Context\n- Now: ${when}\n- macOS user: ${user}\n- User first name: ${firstName}\n- Home folder: ${home}`;
  if (facts.length) {
    ctx += `\n\n# What you remember about the user\n${facts.map((f) => `- ${f}`).join('\n')}`;
  }
  return PERSONA + ctx;
}

function buildSessionConfig() {
  return {
    type: 'realtime',
    model: realtimeModel(),
    instructions: buildInstructions(),
    audio: {
      input: {
        transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
        turn_detection: {
          type: 'server_vad',
          silence_duration_ms: 480,
          prefix_padding_ms: 300,
          threshold: 0.72,
        },
        noise_reduction: { type: 'near_field' },
      },
      output: { voice: voiceName(), speed: 1.06 },
    },
    tools: TOOLS,
    tool_choice: 'auto',
  };
}

module.exports = { PERSONA, TOOLS, buildSessionConfig };
