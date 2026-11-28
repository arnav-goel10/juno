# Juno

Talk to your Mac and it does the work.

Juno is a voice assistant that can use your whole Mac the way you would. Say "Hey Juno" or press ⌥Space and ask for anything. It answers out loud, shows what it is doing, and does it: it clicks, types, opens apps, reads your screen, searches the web and draws you an explanation when words aren't enough.

Built for the AI Voice Hackathon Singapore (OpenAI track) on OpenAI Realtime and GPT Computer Use.

## What it can do

- **Drive any app or website.** Email, calendar invites, forms, settings, shopping, anything you would normally click through. You watch it happen on your real screen with a "Juno" cursor, click rings and live captions. Press Esc to take back control.
- **Instant native actions.** Volume, dark mode, music, opening apps, finding files and pressing buttons in native apps by name through the macOS Accessibility API, in well under a second.
- **Show me how.** Ask "how do I turn on Night Shift" and Juno rings the real button on your screen and waits for your click, one step at a time.
- **Look at your screen.** "What's this?" gets an answer about whatever you are looking at.
- **Visual answers.** Numbers come back as animated stat tiles and charts, structures as animated diagrams, and concepts as GPT drawings that stream onto the screen stroke by stroke while Juno talks.
- **Fast facts.** Prices, events and news go through web search in a few seconds.
- **Hands free.** On-device "Hey Juno" wake word, live word-by-word subtitles, and a pill that disappears when you're not using it.

## How it works

```
 you ──voice──▶ Juno pill (renderer) ──WebRTC──▶ OpenAI Realtime  gpt-realtime-2.1
                     │  ▲                                  │
          tool calls │  │ results                          │ speech + function calls
                     ▼  │                                  │
                Electron main ◀────────────────────────────┘
                     │
   ┌────────┬────────┼─────────┬──────────────┬─────────────┬────────────┐
   ▼        ▼        ▼         ▼              ▼             ▼            ▼
 shell  AppleScript read_ui   operate_      guide_me     web_search    draw
                    click_ui  computer      (Computer    (Responses   (streamed
                    (AX API)  (Computer     Use, waits   + web        SVG)
                              Use loop)     for you)     search)
                                 │
                screenshot ──▶ gpt-6.2-sol computer tool ──▶ actions ──▶ hands (Swift CGEvent)
                                 │
                 Overlay: edge line, Juno cursor, click rings, cards, charts, drawings
```

- The pill gets a short-lived client secret from the main process and talks to the Realtime API over WebRTC, so the API key never reaches the UI and latency stays low.
- The model takes the fastest reliable route first: native scripting and the Accessibility API, then vision and Computer Use for anything that only a person could click.
- A small Swift helper posts real mouse and keyboard events, a second one reads app UIs through Accessibility, and a third listens for the wake word on device.
- Every turn and tool call is logged to `~/.juno/trace.jsonl` for debugging.

## Run it

Requirements: macOS 14 or later, Node 22+, Xcode command line tools, an OpenAI API key.

```bash
npm install
mkdir -p ~/.juno && echo "OPENAI_API_KEY=sk-..." > ~/.juno/.env
npm start
```

On first launch, allow Microphone, Accessibility, Screen Recording, Speech Recognition and app Automation when macOS asks. `scripts/preflight.sh` checks everything before a demo.

| Shortcut | Action |
|---|---|
| "Hey Juno" or ⌥Space | Talk |
| Esc | Stop whatever Juno is doing |
| ⌥⇧Space | Show or hide the pill |

## Models

- Voice: `gpt-realtime-2.1` (voice Marin)
- Computer Use and vision: `gpt-6.2-sol`
- Drawings: `gpt-6-luna`, web search: `gpt-5.4-mini`

All of them can be changed with `JUNO_REALTIME_MODEL`, `JUNO_CU_MODEL`, `JUNO_DRAW_MODEL` and `JUNO_SEARCH_MODEL`.

## Safety

Juno has full control of your Mac on purpose. It asks out loud before anything destructive (deleting files, wiping data, sending money), Esc stops any action instantly, and your key stays in `~/.juno/.env` outside the repo.
