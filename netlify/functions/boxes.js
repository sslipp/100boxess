const NOTION_VERSION = "2025-09-03";

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,PATCH,OPTIONS",
    },
    body: JSON.stringify(body),
  };
}

async function notionFetch(path, method, payload) {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("Missing NOTION_TOKEN env var");

  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }

  if (!res.ok) {
    const msg = data?.message || `Notion API error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function pageToBox(page) {
  const p = page.properties || {};

  const idx = p.Idx?.number ?? null;

  const titleArr = p.Name?.title || [];
  const title = titleArr[0]?.plain_text || (idx ? `Сделка ${idx}` : "Сделка");

  const date = p.Date?.date?.start || "";

  const tradeIdArr = p.TradeID?.rich_text || [];
  const tradeId = tradeIdArr[0]?.plain_text || "";

  // Done может быть checkbox, а у тебя сейчас похоже select/status ("FALSE" плашка)
  let done = false;
  if (p.Done?.checkbox !== undefined) done = !!p.Done.checkbox;
  else if (p.Done?.status?.name) done = /^(true|done|yes|1)$/i.test(p.Done.status.name.trim());
  else if (p.Done?.select?.name) done = /^(true|done|yes|1)$/i.test(p.Done.select.name.trim());

  return { pageId: page.id, idx, title, date, tradeId, done };
}

let cache = {
  databaseId: null,
  dataSourceId: null,
  dataSourceSchema: null,
  fetchedAt: 0,
};

async function getDatabaseDataSources(databaseId) {
  const db = await notionFetch(`/databases/${databaseId}`, "GET");
  return db.data_sources || [];
}

async function getDataSourceSchema(dataSourceId) {
  return await notionFetch(`/data_sources/${dataSourceId}`, "GET");
}

function scoreSchema(schema) {
  const props = schema?.properties || {};
  const want = ["Idx", "Done", "TradeID", "Date", "Name"];
  let score = 0;
  for (const k of want) if (props[k]) score++;
  return score;
}

async function resolveDataSource(databaseId) {
  const forced = process.env.NOTION_DATA_SOURCE_ID?.trim();
  if (forced) {
    const schema = await getDataSourceSchema(forced);
    return { id: forced, schema };
  }

  const list = await getDatabaseDataSources(databaseId);
  if (!list.length) throw new Error("No data_sources found for this database (is it shared to the integration?)");

  if (list.length === 1) {
    const schema = await getDataSourceSchema(list[0].id);
    return { id: list[0].id, schema };
  }

  // несколько data sources → выберем тот, где есть нужные колонки
  const enriched = [];
  for (const ds of list) {
    const schema = await getDataSourceSchema(ds.id);
    enriched.push({ id: ds.id, name: ds.name, schema, score: scoreSchema(schema) });
  }

  enriched.sort((a, b) => b.score - a.score);

  if (!enriched[0] || enriched[0].score < 2) {
    // не смогли уверенно выбрать
    const hint = enriched.map(x => ({ id: x.id, name: x.name, score: x.score }));
    const err = new Error("Multiple data sources detected. Set NOTION_DATA_SOURCE_ID env var to pick the correct one.");
    err.status = 400;
    err.data = { available_data_sources: hint };
    throw err;
  }

  return { id: enriched[0].id, schema: enriched[0].schema };
}

function pickOptionName(options, truthy) {
  const arr = Array.isArray(options) ? options : [];
  const re = truthy ? /(true|done|yes|1|✅)/i : /(false|not|no|0|❌)/i;
  const found = arr.find(o => re.test(o?.name || ""));
  if (found?.name) return found.name;

  if (!arr.length) return truthy ? "TRUE" : "FALSE";
  if (truthy) return arr[0].name;
  return (arr[1]?.name) || arr[0].name;
}

function buildDonePatch(schema, valueBool) {
  const prop = schema?.properties?.Done;
  const type = prop?.type;

  if (type === "checkbox") return { checkbox: valueBool };

  if (type === "status") {
    const name = pickOptionName(prop?.status?.options, valueBool);
    return { status: { name } };
  }

  if (type === "select") {
    const name = pickOptionName(prop?.select?.options, valueBool);
    return { select: { name } };
  }

  // fallback — попробуем чекбокс
  return { checkbox: valueBool };
}

async function queryAllPages(dataSourceId) {
  let cursor = undefined;
  const all = [];

  while (true) {
    const payload = {
      page_size: 100,
      sorts: [{ property: "Idx", direction: "ascending" }],
    };
    if (cursor) payload.start_cursor = cursor;

    const data = await notionFetch(`/data_sources/${dataSourceId}/query`, "POST", payload);
    all.push(...(data.results || []));

    if (!data.has_more) break;
    cursor = data.next_cursor;
    if (!cursor) break;
  }

  return all;
}

async function getAllBoxes(databaseId) {
  // cache на 2 минуты, чтобы не дергать schema каждый раз
  const now = Date.now();
  if (cache.databaseId === databaseId && cache.dataSourceId && (now - cache.fetchedAt) < 120_000) {
    const pages = await queryAllPages(cache.dataSourceId);
    return pages.map(pageToBox).filter(b => Number.isFinite(b.idx)).sort((a,b) => a.idx - b.idx);
  }

  const resolved = await resolveDataSource(databaseId);
  cache = { databaseId, dataSourceId: resolved.id, dataSourceSchema: resolved.schema, fetchedAt: now };

  const pages = await queryAllPages(resolved.id);
  return pages.map(pageToBox).filter(b => Number.isFinite(b.idx)).sort((a,b) => a.idx - b.idx);
}

async function updateBox(pageId, patch) {
  const properties = {};

  if (typeof patch.done === "boolean") {
    const donePatch = buildDonePatch(cache.dataSourceSchema, patch.done);
    properties.Done = donePatch;
  }

  if (typeof patch.title === "string") {
    const t = patch.title.trim() || "Сделка";
    properties.Name = { title: [{ text: { content: t } }] };
  }

  if (patch.date !== undefined) {
    properties.Date = patch.date ? { date: { start: patch.date } } : { date: null };
  }

  if (patch.tradeId !== undefined) {
    const v = (patch.tradeId || "").trim();
    properties.TradeID = v ? { rich_text: [{ text: { content: v } }] } : { rich_text: [] };
  }

  const data = await notionFetch(`/pages/${pageId}`, "PATCH", { properties });
  return pageToBox(data);
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === "OPTIONS") return json(200, { ok: true });

    const databaseId = process.env.NOTION_DATABASE_ID;
    if (!databaseId) return json(500, { ok: false, error: "Missing NOTION_DATABASE_ID env var" });

    if (event.httpMethod === "GET") {
      const boxes = await getAllBoxes(databaseId);
      return json(200, { ok: true, boxes });
    }

    if (event.httpMethod === "PATCH") {
      const body = event.body ? JSON.parse(event.body) : {};
      const pageId = body.pageId;
      if (!pageId) return json(400, { ok: false, error: "pageId is required" });

      const updated = await updateBox(pageId, {
        done: body.done,
        title: body.title,
        date: body.date,
        tradeId: body.tradeId,
      });
      return json(200, { ok: true, box: updated });
    }

    return json(405, { ok: false, error: "Method not allowed" });
  } catch (e) {
    const status = e.status || 500;
    return json(status, { ok: false, error: e.message, details: e.data || null });
  }
};
