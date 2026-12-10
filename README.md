# Aerelle Connect

A self-hostable WhatsApp CRM for Aerelle studios — shared inbox, contacts,
pipelines, broadcasts, no-code automations, an AI reply assistant, and a
scoped REST API — built on the official WhatsApp Business (Meta Cloud API).

Aerelle Connect runs as a companion service to the Aerelle booking app: studios
on the premium plan get a CRM workspace linked to their Aerelle account, so
member conversations, deals, and follow-ups live next to classes and sales.

## Stack

- **Next.js 16** (App Router, server actions) / **React 19** / **TypeScript**
- **Tailwind CSS v4**
- **Supabase** (Postgres, Auth, Storage, Row-Level Security)
- **Meta Cloud API** — the official WhatsApp Business API

## Features

- **Shared inbox** — team conversations with assignment and roles
  (owner / admin / agent / viewer)
- **Contacts & pipelines** — Kanban deal stages
- **Broadcasts** — Meta-approved message templates
- **Automations & flows** — no-code triggers and actions
- **AI reply assistant** — bring your own OpenAI / Anthropic key; no per-seat AI fees
- **REST API** `/api/v1` with scoped keys, plus an MCP server

## Getting started

1. Create a Supabase project and run the migrations in `supabase/`.
2. Copy `.env.example` to `.env.local` and fill in Supabase + Meta credentials.
   Set `NEXT_PUBLIC_SITE_URL` to this deployment's URL (used for invite links).
3. `npm install && npm run dev`

See `.env.example` for the full list of environment variables, and the
`docs/` directory for Supabase and WhatsApp setup.

## Credits

Aerelle Connect is based on **[wacrm](https://github.com/ArnasDon/wacrm)**, an
open-source WhatsApp CRM template by Arnas Don, used under the MIT License.
This is a rebranded fork adapted for Aerelle; the original project and its
trademarks belong to their respective owners. See `LICENSE`.

## License

MIT — see `LICENSE`.
