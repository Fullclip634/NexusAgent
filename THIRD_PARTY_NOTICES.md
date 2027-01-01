# Third-party notices

## Brand icons

NexusAgent displays the official marks of the AI providers and CLIs it can connect to. These marks are **trademarks of their respective owners** and are used only to identify the service a thread or connection talks to. Their use does not imply affiliation with, sponsorship by, or endorsement from those owners.

The glyph geometry and colors are bundled inline in `src/components/icons/brandPaths.ts` and `src/components/ProviderIcon.tsx` (SVG paths, except the Hermes Agent mark, a 48 px PNG data URI). No icon is loaded from the network at runtime.

| Mark | Used for | Source | License / terms |
| --- | --- | --- | --- |
| Anthropic | Anthropic API (explicit mark) | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Claude | Claude models (Direct API) | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Claude Code | Claude Code CLI | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| OpenAI | GPT models and Codex CLI | [openai.com/favicon.svg](https://openai.com/favicon.svg) | Trademark of OpenAI |
| Google Gemini | Gemini models | Gemini wordmark, [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Google_Gemini_logo.svg) (star and gradient extracted) | Trademark of Google |
| Google Antigravity | Antigravity CLI | [antigravity.google/favicon.svg](https://antigravity.google/favicon.svg) (background removed) | Trademark of Google |
| Groq | Groq preset | [groq.com/favicon.svg](https://groq.com/favicon.svg) (bolt extracted) | Trademark of Groq |
| DeepSeek | DeepSeek preset | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| OpenRouter | OpenRouter preset | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Ollama | Ollama preset | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| LM Studio | LM Studio preset | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| GitHub Copilot | GitHub Copilot CLI | [Simple Icons](https://simpleicons.org/) (Primer icon) | CC0 1.0 / MIT |
| OpenCode | OpenCode CLI | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| CodeBuddy | CodeBuddy / WorkBuddy CLI | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Cline | Cline CLI | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Qwen | Qwen models on custom endpoints | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Mistral AI | Mistral models on custom endpoints | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Meta | Llama models on custom endpoints | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Moonshot AI | Kimi / Moonshot models on custom endpoints | [Simple Icons](https://simpleicons.org/) | CC0 1.0 |
| Kilo Code | Kilo Code CLI | [kilocode.ai](https://kilocode.ai) official square logo | Trademark of Kilo Code |
| Pi | Pi CLI | [pi.dev/favicon.svg](https://pi.dev/favicon.svg) | Trademark of Earendil Works |
| Hermes Agent | Hermes Agent CLI | [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) desktop `mono.png` | Trademark of Nous Research |
| Cursor (geometric stand-in) | Cursor CLI | Drawn for NexusAgent (isometric cube); no official vector mark was available | Trademark of Anysphere |
| Grok Build (geometric stand-in) | Grok Build CLI | Drawn for NexusAgent (ring with orbit slash); no official vector mark was available | Trademark of xAI |

Simple Icons files are released under CC0 1.0; the trademarks themselves remain the property of their owners. If you are a rights holder and want a mark changed or removed, please open an issue.
## MCP server icons

MCP servers are user-defined, so NexusAgent matches a configured server name (and, for generic names, its command, args, or URL) against a fixed set of well-known services. Matching marks are bundled inline in `src/components/icons/mcpBrandPaths.ts` and `src/components/McpIcon.tsx`; nothing is fetched at runtime. As with the provider marks above, these are **trademarks of their respective owners** and are used only to identify the server a user configured.

All MCP marks are 24x24 single-path glyphs from [Simple Icons](https://simpleicons.org/) (CC0 1.0): GitHub, GitLab, Git, Slack, Notion, Linear, Sentry, Playwright, Puppeteer, PostgreSQL, SQLite, Redis, MongoDB, Docker, Kubernetes, AWS, Azure, Google Cloud, Google Drive, Google Calendar, Gmail, Jira, Atlassian, Confluence, Figma, Stripe, Supabase, Cloudflare, Grafana, Datadog, Vercel, Netlify, Neon, Perplexity, Obsidian, npm, Airtable, Asana, Trello, HubSpot, Shopify, Todoist, Discord, Telegram, YouTube, Spotify and Brave. Slack, AWS and Google Calendar come from Simple Icons 13.21.0, and Playwright and Azure from 12.4.0 — the last releases that still shipped those marks. Utility servers without a brand (filesystem, fetch, memory, sequential thinking, time) and unrecognized servers use generic icons from [Lucide](https://lucide.dev/) (ISC).

