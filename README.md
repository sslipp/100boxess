# 100 Boxes: Notion-synced Challenge Tracker

A small web app for tracking a **100-trade challenge**. Every trade is one square on a GitHub-style 10×10 grid. Click a square to mark it done, and the change is written straight to a **Notion** database.

The Notion token never reaches the browser. All requests go through a **Netlify serverless function** that works as a thin, CORS-enabled proxy.

## Features

- 🟩 **Grid view**: 100 squares with contribution-graph styling; hover a square to see its details, click to toggle it
- 📋 **List view**: deals with checkboxes; click a row to edit its name, date and trade ID
- 🔄 **Two-way Notion sync**: reads and updates pages in a Notion database (Notion API `2025-09-03`, data sources)
- 📊 Live progress: completed count and percentage
- 🔐 Secrets stay on the server, in environment variables only

## How it works

```
Browser (index.html)  ──GET / PATCH──▶  Netlify Function (/netlify/functions/boxes.js)  ──▶  Notion API
```

The function maps each Notion page to a simple object `{ pageId, idx, title, date, tradeId, done }`. The `Done` property can be a checkbox, a select or a status.

## Notion database schema

| Property | Type |
|---|---|
| `Name` | Title |
| `Idx` | Number (1–100) |
| `Date` | Date |
| `TradeID` | Text |
| `Done` | Checkbox / Select / Status |

## Setup

1. Create a Notion integration and share your database with it.
2. Deploy the repo to Netlify. `netlify.toml` is already configured.
3. Set environment variables in Netlify:

| Variable | Description |
|---|---|
| `NOTION_TOKEN` | Internal integration secret |
| `NOTION_DATABASE_ID` | ID of the Notion database |
| `NOTION_DATA_SOURCE_ID` | *(optional)* specific data source ID |

To run locally:

```bash
npm i -g netlify-cli
netlify dev
```

## Tech

HTML · CSS · vanilla JavaScript · Netlify Functions (Node.js) · Notion API
