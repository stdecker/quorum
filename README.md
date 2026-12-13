# Quorum

A Windows desktop app for local models (Ollama), Claude, Gemini and ChatGPT, all in one window. You can ask one model, or send the same question to several and have one of them compare the answers.

Claude runs through Claude Code, so your skills, plugins, `CLAUDE.md` and connectors work the same way they do there. Local models run fully offline.

## Features

- **Auto model.** The default. A local model sorts each request by difficulty and whether it needs tools, then the cheapest suitable model answers: small local, then strong local, then Gemini or ChatGPT, then Claude. A local check reviews answers from free models and passes the request up when one falls short or runs past a time limit. It asks before anything leaves your PC (always, once per chat, every time, or never), and the order is yours to change.
- **Slides.** Describe a talk and attach your material. A local model writes a storyboard for your approval, then speaker notes, and a deck-building skill makes the .pptx, PDF and review sheet from your own template.
- **Chats and projects.** Each project can have its own folder, default model, permission level and instructions, and any chat can override them.
- **Ask the quorum.** Send one message to several models, see the answers side by side, then have a model of your choice list where they agree, where they disagree and which claims to verify.
- **Check.** Have a second model check an answer against your question and files.
- **Folder access for every model.** Local models (except Phi-4), and optionally Gemini and ChatGPT, can read, search and edit files in the chat's folder and run allowed commands, under the same permission levels as Claude.
- **Local model management.** Download and remove Ollama models, rename or hide them, set context size and thinking, and pick skills a local model always follows.
- **Files and images.** Attach documents and images, see the files Claude writes, and export a chat or a single answer to Markdown or Word.
- **Customizable.** Write your own permission levels (which commands Claude may run), choose which connectors it may use, edit the comparison and check instructions, and set your start-screen cards and saved prompts. Settings has a search box.
- **Cost tracking.** Estimated Claude cost per chat, plus a monthly total.

## Requirements

Install whichever of these you plan to use. Quorum shows which ones it finds.

- [Node.js](https://nodejs.org) 20 or later
- [Ollama](https://ollama.com) for local models
- [Claude Code](https://docs.claude.com/en/docs/claude-code), signed in
- [Gemini CLI](https://github.com/google-gemini/gemini-cli) and/or [Codex CLI](https://github.com/openai/codex), signed in
- [pandoc](https://pandoc.org), only for Word export
- For Slides: Python 3 and a `deck-prep` skill in `~/.claude/skills/deck-prep` (with `build_deck.py` and `render.py`), plus LibreOffice and Poppler for the PDF and slide images

## Run it

```
npm install
npm start
```

To build a standalone `Quorum.exe` in `dist/Quorum-win32-x64`:

```
npm run package
```

Chats and settings are stored in `%APPDATA%\Quorum` and never leave your computer, except what you send to a cloud model.

## Privacy

Local models never send anything off your computer. Messages to Claude, Gemini or ChatGPT go to Anthropic, Google or OpenAI through your own accounts. Gemini and ChatGPT run read-only. What Claude may do is set by the permission level you pick for each chat.

## License

AGPL-3.0. This repo includes [marked](https://github.com/markedjs/marked) (MIT) and [DOMPurify](https://github.com/cure53/DOMPurify) (Apache-2.0 or MPL-2.0). Their licenses are in `src/renderer/vendor`.
