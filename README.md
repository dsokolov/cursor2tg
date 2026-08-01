# cursor2tg

Telegram bot that drives **local** Cursor SDK agents (`@cursor/sdk`) against whitelisted workspace directories. Multiple Telegram users with per-user workspace ACL, disk-backed dialogs, serial message queue, long polling.

**Source-available** under [PolyForm Noncommercial 1.0.0](LICENSE): free non-commercial use and derivative non-commercial products with attribution; commercial use requires a separate permission.

Do **not** commit `.env`, `config.yaml`, or `data/` — they hold tokens, Telegram user ids, and session state. Copy from `.env.example` / `config.example.yaml` instead.

## Requirements

- Node.js **≥ 22.13**
- Cursor account API key (local agent runtime on the **host**)
- Telegram bot token from [@BotFather](https://t.me/BotFather)

## Setup

```bash
cp .env.example .env
cp config.example.yaml config.yaml
```

Edit `.env`:

```env
TELEGRAM_BOT_TOKEN=…
CURSOR_API_KEY=…
```

Edit `config.yaml`:

- `workspaces` — global list of `alias` + absolute `path` (must exist and be readable)
- `users` — Telegram numeric `id` plus `workspaces` (subset of aliases that user may access)
- `models` / `defaultModelId` — model ids the SDK accepts (shared by all users)
- `storage.dir` — session + `access.log` directory (default `./data`)

Install and build:

```bash
npm install
npm run build
```

## Run (preferred: host)

```bash
npm start
```

Dev (tsx, no build step):

```bash
npm run dev
```

### Smoke path

1. Message the bot → `/start`
2. **Каталог** → pick a workspace
3. **Диалоги** → **Новый диалог** (or pick an existing one)
4. Optionally **Модель**
5. Send a text prompt → bot replies «Думаю…», then the final answer (split if long)
6. **Статус** shows cwd, dialog, model, queue length, busy/idle
7. `/cancel` — drains your queued prompts; stops the in-flight run only if it is yours
8. Restart `npm start` → same dialog resumes via stored `agentId`

## `/cancel`

Clears your pending queued prompts. If the in-flight agent run belongs to you, it is cancelled too (when the runtime supports cancel). Other users' jobs are left alone.

## Docker

Compose mounts `config.yaml`, `./data`, and a host projects directory:

```bash
# optional: parent dir that contains your workspace folders
export HOST_WORKSPACES_DIR="$HOME/Projects"
# In config.yaml, set workspace paths to container paths, e.g. /workspaces/my-app
docker compose up --build
```

### Caveats (local Cursor SDK)

- **Host is preferred.** The local SDK needs Cursor’s agent runtime/binaries and a normal desktop environment. A slim container often cannot run full local agents even with workspace bind-mounts.
- Use Docker mainly to isolate the Telegram process and persist `data/`; keep workspaces on the host and point `config.yaml` paths at the mounts.
- If agents fail to start in Docker, run `npm start` on the host instead — that is the supported path.

## Layout

| Path | Role |
|------|------|
| `src/index.ts` | Bootstrap, queue worker, shutdown |
| `src/config.ts` | YAML + `.env` load/validate |
| `src/access.ts` | User allowlist + workspace ACL helpers |
| `src/bot/` | grammY UI, auth, menus |
| `src/cursor/` | Cursor SDK agent manager |
| `src/session/` | Per-user file store, retention GC, serial queue |
| `data/` | Runtime state (gitignored); `states/{userId}.json` + `dialogs/` |

## License

[PolyForm Noncommercial License 1.0.0](LICENSE). Non-commercial use, modification, and distribution are allowed; keep the license notice and attribution. This is **not** an OSI Open Source license (commercial use is excluded). For commercial licensing, contact the copyright holder.
